#!/usr/bin/env node
const { spawn, spawnSync } = require('node:child_process');

const sqliteHeader = Buffer.from('SQLite format 3\0', 'latin1');
const walHeaders = [Buffer.from('377f0682', 'hex'), Buffer.from('377f0683', 'hex')];
const journalHeader = Buffer.from('d9d505f920a163d7', 'hex');
const suspiciousName = name => (
  /(?:\.db|\.sqlite3?|\.backup-[^/]*)(?:-(?:wal|shm|journal))?$/i.test(name)
  || /(?:\.db|\.sqlite3?)(?:\.(?:bak|backup|partial|tmp))(?:-(?:wal|shm|journal))?$/i.test(name)
  || /(?:^|\/)\.propinet-(?:sqlite-(?:backup|restore|decrypt)|encrypted-export)-[^/]*\.partial(?:-(?:wal|shm|journal))?$/i.test(name)
  || /(?:^|\/)\.[^/]+\.\d{8}T\d+Z-[^/]+\.partial(?:-(?:wal|shm|journal))?$/i.test(name)
);

const sensitiveName = name => (
  (/(?:^|\/)\.env(?:\.[^/]*)?$/i.test(name) && !/\.env\.(?:example|sample|template)$/i.test(name))
  || /(?:^|\/)(?:\.npmrc|\.pypirc|\.netrc|credentials|id_rsa|id_ed25519)$/i.test(name)
  || /\.(?:key|p12|pfx|keystore)$/i.test(name)
);

const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/,
  /\bAGE[-]SECRET[-]KEY[-]1[A-Z0-9]{30,}\b/i,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,255}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk_live_[A-Za-z0-9]{20,255}\b/
];
const databaseCredentialPattern = /\b(?:postgres(?:ql)?|mysql):\/\/[^\s/:@]+:([^\s/@]{8,})@[^\s/]+/gi;
const secretAssignment = /\b(?:JWT_SECRET|ADMIN_PASSWORD|RESEND_API_KEY|TWILIO_AUTH_TOKEN|PAYSTACK_SECRET_KEY|PAYSTACK_WEBHOOK_SECRET|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET)\s*[:=]\s*(['"])([^'"\r\n]{16,256})\1/g;
const isSyntheticCredential = value => (
  /^(?:test|dummy|fake|synthetic|example|sample|replace|placeholder|your[-_]|development|dev[-_]|ci[-_]only)/i.test(value)
);
const hasSecret = text => {
  if (secretPatterns.some(pattern => pattern.test(text))) return true;
  for (const match of text.matchAll(databaseCredentialPattern)) {
    if (!isSyntheticCredential(match[1])) return true;
  }
  for (const match of text.matchAll(secretAssignment)) {
    if (!isSyntheticCredential(match[2])) return true;
  }
  return false;
};

const inspectBlob = (object, cwd, scanSecrets) => new Promise((resolve, reject) => {
  const child = spawn('git', ['cat-file', 'blob', object], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let header = Buffer.alloc(0);
  let tail = '';
  let secret = false;
  let errorOutput = '';
  child.stdout.on('data', chunk => {
    if (header.length < 16) header = Buffer.concat([header, chunk.subarray(0, 16 - header.length)]);
    if (scanSecrets && !secret) {
      const text = tail + chunk.toString('latin1');
      secret = hasSecret(text);
      tail = text.slice(-1024);
    }
  });
  child.stderr.on('data', chunk => { errorOutput += chunk.toString(); });
  child.on('error', reject);
  child.on('close', code => {
    if (code !== 0) reject(new Error(`Unable to inspect Git object: ${errorOutput.trim()}`));
    else resolve({ header, secret });
  });
});

const scanIndex = async (cwd = process.cwd(), options = {}) => {
  const scanAllSecrets = options.scanAllSecrets === true;
  const result = spawnSync('git', ['ls-files', '--stage', '-z'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw result.error || new Error(`Unable to inspect Git index: ${result.stderr.trim()}`);
  }
  const changed = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
    cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024
  });
  if (changed.error || changed.status !== 0) {
    throw changed.error || new Error(`Unable to inspect staged paths: ${changed.stderr.trim()}`);
  }
  const stagedNames = new Set(changed.stdout.split('\0').filter(Boolean));
  const findings = [];
  const entries = [];
  for (const entry of result.stdout.split('\0').filter(Boolean)) {
    const match = /^(\d+) ([a-f0-9]+) (\d+)\t([\s\S]*)$/.exec(entry);
    if (!match) throw new Error('Unable to parse Git index entry.');
    const [, mode, object, stage, name] = match;
    if (mode === '160000') continue;
    if (suspiciousName(name)) {
      findings.push({ name, stage, reason: 'database or backup filename' });
      continue;
    }
    if (sensitiveName(name)) {
      findings.push({ name, stage, reason: 'sensitive configuration or credential filename' });
      continue;
    }
    if (mode === '120000') continue;
    const { header, secret } = await inspectBlob(object, cwd, scanAllSecrets || stagedNames.has(name));
    if (header.equals(sqliteHeader) || walHeaders.some(wal => header.subarray(0, 4).equals(wal))
      || header.subarray(0, 8).equals(journalHeader)) {
      findings.push({ name, stage, reason: 'SQLite, WAL or rollback journal file signature' });
    } else if (secret) {
      findings.push({ name, stage, reason: 'potential credential or private key in staged content' });
    } else {
      entries.push({ name, stage });
    }
  }
  const databaseNames = new Set(findings.map(finding => finding.name));
  for (const entry of entries) {
    const sidecar = /^(.*)-(?:wal|shm|journal)$/i.exec(entry.name);
    if (sidecar && databaseNames.has(sidecar[1])) {
      findings.push({ ...entry, reason: 'sidecar of indexed database' });
    }
  }
  return findings;
};

if (require.main === module) {
  const scanAllSecrets = process.argv.slice(2).includes('--all-secrets');
  scanIndex(process.cwd(), { scanAllSecrets }).then(findings => {
    if (findings.length) {
      console.error('Potential sensitive data in the Git index; review before committing:');
      for (const finding of findings) {
        console.error(`  ${JSON.stringify(finding.name)} (index stage ${finding.stage}: ${finding.reason})`);
      }
      process.exitCode = 1;
    } else {
      console.log('No recognized SQLite artifacts or staged credentials found in the Git index.');
    }
  }).catch(error => {
    console.error(`SQLite index scan failed: ${error.message}`);
    process.exitCode = 2;
  });
}

module.exports = { scanIndex };
