const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const section = (start, end) => {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return source.slice(first, last);
};

test('reset interface removes token from URL and submits matching passwords privately', async () => {
  const token = 'a'.repeat(64);
  let markup = '';
  let replaced;
  const requests = [];
  const messages = [];
  let cleared = false;
  const context = {
    window: {
      location: { hash: `#reset=${token}`, pathname: '/', search: '' },
      history: { replaceState: (_state, _title, url) => { replaced = url; } }
    },
    FormData: class {
      constructor(form) { this.values = form.values; }
      entries() { return Object.entries(this.values); }
    },
    openDialog: value => { markup = value; },
    dialogHeader: (_kicker, title) => title,
    escapeHtml: value => String(value),
    apiRequest: async (route, options) => {
      requests.push({ route, body: JSON.parse(options.body) });
      return { message: 'Done' };
    },
    clearSession: () => { cleared = true; },
    showToast: message => messages.push(message),
    console: { error() {} }
  };
  vm.createContext(context);
  vm.runInContext(section('let resetToken =', '\nconst photo'), context);
  vm.runInContext(section('function openLogin()', '\nfunction openListingForm'), context);
  vm.runInContext(section('async function handleSubmit(event)', '\nfunction openReport('), context);
  assert.equal(replaced, '/');
  context.openLogin();
  assert.match(markup, /Forgot password/);
  context.openForgotPassword();
  assert.match(markup, /requestPasswordResetForm/);
  await context.handleSubmit({
    preventDefault() {},
    target: { id: 'requestPasswordResetForm', values: { email: ' user@example.test ' }, querySelector: () => null }
  });
  assert.equal(requests[0].route, '/auth/password-reset/request');
  assert.equal(requests[0].body.email, 'user@example.test');
  context.openResetPassword();
  assert.match(markup, /resetPasswordForm/);
  assert.equal(markup.includes(token), false);
  await context.handleSubmit({
    preventDefault() {},
    target: { id: 'resetPasswordForm', values: { newPassword: 'new-password', confirmPassword: 'mismatch' }, querySelector: () => null }
  });
  assert.equal(requests.length, 1);
  assert.match(messages.pop(), /do not match/);
  await context.handleSubmit({
    preventDefault() {},
    target: { id: 'resetPasswordForm', values: { newPassword: 'new-password', confirmPassword: 'new-password' }, querySelector: () => null }
  });
  assert.equal(requests[1].route, '/auth/password-reset/confirm');
  assert.equal(requests[1].body.token, token);
  assert.equal(cleared, true);
  assert.match(markup, /Log in to PROPINET/);
  assert.equal(vm.runInContext('resetToken', context), '');
});

test('invalid reset fragments are removed and never retained', () => {
  let replaced;
  const context = {
    window: {
      location: { hash: '#reset=invalid', pathname: '/', search: '?view=home' },
      history: { replaceState: (_state, _title, url) => { replaced = url; } }
    }
  };
  vm.createContext(context);
  vm.runInContext(section('let resetToken =', '\nconst photo'), context);
  assert.equal(replaced, '/?view=home');
  assert.equal(vm.runInContext('resetToken', context), '');
});
