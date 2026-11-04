const STORAGE = {
  messages: "propinet-messages-v1",
  saved: "propinet-saved-v1"
};
const configuredApiBase = window.PROPINET_API_BASE_URL?.replace(/\/+$/, "");
const API_BASE = `${configuredApiBase || ""}/api`;

const photo = (id, width = 900) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${width}&q=80`;
const initialListings = [
  { id: "p-101", type: "sale", propertyType: "House", title: "Family home with room to grow", location: "Lekki Phase 1, Lagos", price: 285000000, currency: "NGN", suffix: "", beds: 4, baths: 3, size: "4-bedroom detached", image: photo("photo-1600607687939-ce8a6c25118c"), description: "Illustrative sample listing. A bright family home with a private garden, generous living areas and secure parking. Contact the listing owner to confirm availability, title documents, fees and viewing details.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: true },
  { id: "p-102", type: "sale", propertyType: "Apartment", title: "Modern apartment near the city", location: "Victoria Island, Lagos", price: 195000000, currency: "NGN", suffix: "", beds: 3, baths: 3, size: "3-bedroom apartment", image: photo("photo-1600210492486-724fe5c67fb0"), description: "Illustrative sample listing. Contemporary apartment with open-plan living, a private balcony and secure parking. Ask the owner to confirm service charges, title documents and viewing availability.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: true },
  { id: "p-103", type: "sale", propertyType: "Land", title: "Residential plot in a growing neighborhood", location: "Epe, Lagos", price: 28000000, currency: "NGN", suffix: "", beds: null, baths: null, size: "600 sqm plot", image: photo("photo-1500382017468-9049fed747ef"), description: "Illustrative sample listing. A level residential plot with road access in a developing part of Epe. Verify the survey, title, permitted use, access and all transaction details independently before purchase.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: false },
  { id: "p-104", type: "sale", propertyType: "House", title: "A calm place to come home to", location: "Gwarinpa, Abuja", price: 165000000, currency: "NGN", suffix: "", beds: 4, baths: 4, size: "4-bedroom terrace", image: photo("photo-1600607687920-4e2a09cf159d"), description: "Illustrative sample listing. Four bedrooms, practical living spaces and off-street parking in a well-connected part of Abuja. Confirm title, fees, amenities and inspection details with the owner.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: false },
  { id: "p-105", type: "rent", propertyType: "Apartment", title: "Furnished apartment, ready to move in", location: "Ikeja GRA, Lagos", price: 6500000, currency: "NGN", suffix: " / year", beds: 2, baths: 2, size: "2-bedroom apartment", image: photo("photo-1600566753086-00f18fb6b3ea"), description: "Illustrative sample listing. Furnished two-bedroom apartment with a bright living area and secure parking. Confirm the annual rent, service charge, caution deposit and lease terms directly with the owner.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: true },
  { id: "p-106", type: "rent", propertyType: "House", title: "Space for the whole family", location: "Wuse 2, Abuja", price: 12000000, currency: "NGN", suffix: " / year", beds: 3, baths: 3, size: "3-bedroom house", image: photo("photo-1600607687920-4e2a09cf159d"), description: "Illustrative sample listing. A comfortable three-bedroom home with a private outdoor area and covered parking. Contact the owner to confirm availability, rent, fees and viewing arrangements.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: true },
  { id: "p-107", type: "rent", propertyType: "Apartment", title: "Bright two-bedroom in the Garden City", location: "New GRA, Port Harcourt", price: 4800000, currency: "NGN", suffix: " / year", beds: 2, baths: 2, size: "2-bedroom apartment", image: photo("photo-1600210492486-724fe5c67fb0"), description: "Illustrative sample listing. Well-laid-out apartment near everyday amenities. Ask about power, water, service charges, lease duration and inspection before making any payment.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: false },
  { id: "p-108", type: "lease", propertyType: "Commercial", title: "Open-plan commercial space", location: "Yaba, Lagos", price: 18000000, currency: "NGN", suffix: " / year", beds: 0, baths: 2, size: "1,760 sq ft", image: photo("photo-1497366754035-f200968a6e72"), description: "Illustrative sample listing. Flexible commercial space suited to an office, studio or retail concept. Confirm permitted use, lease terms, service charges and fit-out conditions with the owner.", verified: false, sample: true, status: "sample", owner: "Sample property owner", contact: "2348000000000", featured: false },
  { id: "p-109", type: "development", propertyType: "Professional service", title: "Architecture, planning and design", location: "Lagos · Available nationwide", price: 0, currency: "", suffix: "", beds: null, baths: null, size: "Architecture & planning", image: photo("photo-1487958449943-2429e8be8625"), description: "Illustrative sample listing. Architecture practice offering feasibility, planning and design services for residential and mixed-use projects. Check credentials and references directly.", verified: false, sample: true, status: "sample", owner: "Sample professional", contact: "2348000000000", featured: true },
  { id: "p-110", type: "machinery", propertyType: "Machinery", title: "Heavy equipment maintenance", location: "Lagos · Ogun · Oyo", price: 0, currency: "", suffix: "", beds: null, baths: null, size: "Equipment servicing", image: photo("photo-1581092160562-40aa08e78837"), description: "Illustrative sample listing. Heavy equipment service for planned maintenance and site call-outs. Confirm qualifications, coverage area, availability and rates directly.", verified: false, sample: true, status: "sample", owner: "Sample service provider", contact: "2348000000000", featured: false }
];

const categoryConfig = {
  buy: { types: ["sale"], title: "Places worth a closer look", subtitle: "A few thoughtful finds, selected for you." },
  rent: { types: ["rent"], title: "A good place to come home to", subtitle: "Find a rental that fits the way you live." },
  lease: { types: ["lease"], title: "Lease space for your next move", subtitle: "Longer-term options for people and businesses." },
  develop: { types: ["development"], title: "The right people to build with", subtitle: "Meet architects, engineers and construction teams." },
  cleaning: { types: ["cleaning"], title: "Cleaning services near you", subtitle: "Compare local cleaning providers and send a service request." },
  marketplace: { types: ["vehicle", "machinery", "mechanic"], title: "Keep your plans moving", subtitle: "Connect vehicle and machinery owners with mechanics and technicians." }
};

const readStore = (key, fallback) => {
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return fallback;
    const parsed = JSON.parse(saved);
    if (Array.isArray(parsed)) return parsed;
    console.warn(`Ignoring invalid saved data for ${key}; expected an array.`);
  } catch (error) {
    console.warn(`Could not read saved data for ${key}.`, error);
  }
  return fallback;
};
const writeStore = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    console.error(`Could not save data for ${key}.`, error);
    showToast("Your browser could not save this change. Check its storage settings and try again.");
    return false;
  }
};
let listings = initialListings;
let messages = readStore(STORAGE.messages, []);
let savedListings = readStore(STORAGE.saved, []);
let authToken = sessionStorage.getItem("propinet-token") || "";
let currentUser = (() => {
  try {
    return JSON.parse(sessionStorage.getItem("propinet-user") || "null");
  } catch (error) {
    console.warn("Could not read the current session.", error);
    return null;
  }
})();
let activeCategory = "buy";
let activeAdminTab = "listings";
let listingsLoading = true;
let adminDashboard = null;
let toastTimer;
let detailRequestId = 0;

const $ = (selector, root = document) => root.querySelector(selector);
const dialog = $("#appDialog");
const dialogContent = $("#dialogContent");
const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const money = (listing) => listing.price ? `₦${Number(listing.price).toLocaleString("en-NG")}${listing.suffix || ""}` : "Contact for a quote";
const whatsappUrl = (listing) => {
  const phone = String(listing.contact || "").replace(/\D/g, "");
  if (!phone) return "";
  const internationalPhone = phone.startsWith("0") ? `234${phone.slice(1)}` : phone.startsWith("234") ? phone : phone;
  const message = `Hello, I saw your listing on PROPINET GLOBAL: ${listing.title} in ${listing.location}. Is it available?`;
  return `https://wa.me/${internationalPhone}?text=${encodeURIComponent(message)}`;
};
const typeLabel = type => ({
  sale: "For sale",
  rent: "For rent",
  lease: "For lease",
  development: "Builders & developers",
  vehicle: "Vehicle owner",
  machinery: "Machinery owner",
  mechanic: "Mechanic / technician",
  cleaning: "Cleaning service"
})[type] || type;
const propertyDetails = listing => [listing.beds ? `${listing.beds} beds` : "", listing.baths ? `${listing.baths} baths` : "", listing.size || ""].filter(Boolean);
const apiListing = listing => ({
  ...listing,
  id: String(listing.id),
  backend: true,
  sample: Boolean(listing.sample),
  featured: Boolean(listing.featured),
  verified: Boolean(listing.verified),
  price: Number(listing.price) || 0
});

async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (authToken) headers.set("Authorization", `Bearer ${authToken}`);
  const response = await fetch(`${API_BASE}${path}`, { ...options, headers });
  let payload = {};
  try {
    payload = await response.json();
  } catch (error) {
    if (response.ok) throw new Error("The server returned an invalid response.");
  }
  if (response.status === 401 && !path.includes("/auth/login")) clearSession();
  if (!response.ok) throw new Error(payload.message || `Request failed (${response.status}).`);
  return payload;
}

function persistSession(session) {
  try {
    sessionStorage.setItem("propinet-token", session.token);
    sessionStorage.setItem("propinet-user", JSON.stringify(session.user));
    sessionStorage.removeItem("propinet-demo-user");
  } catch (error) {
    console.error("Could not store the authenticated session.", error);
    throw new Error("This browser could not keep you signed in. Check its storage settings and try again.");
  }
  authToken = session.token;
  currentUser = session.user;
  updateAccountButton();
}

function clearSession() {
  sessionStorage.removeItem("propinet-token");
  sessionStorage.removeItem("propinet-user");
  sessionStorage.removeItem("propinet-demo-user");
  authToken = "";
  currentUser = null;
  adminDashboard = null;
  updateAccountButton();
}

function updateAccountButton() {
  const label = currentUser ? `Hi, ${currentUser.name.split(" ")[0]}` : "Log in";
  document.querySelectorAll('[data-action="account"]').forEach(button => {
    button.textContent = label;
  });
}

function requireLogin(message = "Please log in to continue.") {
  if (authToken && currentUser) return true;
  showToast(message);
  openLogin();
  return false;
}

function setMobileMenuOpen(isOpen) {
  $(".site-header").classList.toggle("menu-open", isOpen);
  const menuButton = $(".mobile-menu");
  menuButton.setAttribute("aria-expanded", String(isOpen));
  menuButton.setAttribute("aria-label", isOpen ? "Close menu" : "Open menu");
}

function renderListings() {
  const config = categoryConfig[activeCategory];
  $("#listingHeading").textContent = config.title;
  $("#listingSubheading").textContent = config.subtitle;
  if (listingsLoading) {
    $("#resultCount").textContent = "Loading…";
    $("#emptyState").hidden = true;
    $("#listingGrid").setAttribute("aria-busy", "true");
    $("#listingGrid").innerHTML = '<p class="search-hint" role="status">Loading listings…</p>';
    return;
  }
  $("#listingGrid").removeAttribute("aria-busy");
  const location = $("#locationSearch").value.trim().toLowerCase();
  const selectedType = $("#propertyType").value;
  const maxPrice = Number($("#priceMax").value) || Infinity;
  let matches = listings.filter(listing => config.types.includes(listing.type) && listing.status !== "removed");
  if (location) matches = matches.filter(listing => `${listing.location} ${listing.title} ${listing.description}`.toLowerCase().includes(location));
  if (selectedType) matches = matches.filter(listing => listing.propertyType === selectedType);
  if (Number.isFinite(maxPrice)) matches = matches.filter(listing => listing.price > 0 && listing.price <= maxPrice);
  const sort = $("#sortListings").value;
  if (sort === "price-low") matches.sort((a, b) => (a.price || Infinity) - (b.price || Infinity));
  if (sort === "price-high") matches.sort((a, b) => (b.price || 0) - (a.price || 0));
  if (sort === "featured") matches.sort((a, b) => Number(b.featured) - Number(a.featured));
  $("#resultCount").textContent = `${matches.length} ${matches.length === 1 ? "result" : "results"}`;
  $("#emptyState").hidden = matches.length > 0;
  $("#listingGrid").innerHTML = matches.map((listing, index) => {
    const details = propertyDetails(listing);
    const verified = listing.verified;
    const badge = listing.external && listing.sourceVerified
      ? "Source reviewed"
      : listing.sample ? "Sample listing" : verified ? "Verified listing" : "Under review";
    return `<article class="listing-card" data-action="detail" data-id="${escapeHtml(listing.id)}" tabindex="0" aria-label="View details for ${escapeHtml(listing.title)}">
      <div class="card-image"><img src="${escapeHtml(listing.image)}" alt="${escapeHtml(listing.title)}" loading="lazy" /><span class="card-badge ${listing.sample || (!verified && !listing.sourceVerified) ? "pending" : ""}">${escapeHtml(badge)}</span><span class="card-category">${escapeHtml(typeLabel(listing.type))}</span><button class="save-button ${savedListings.includes(listing.id) ? "saved" : ""}" data-action="save" data-id="${escapeHtml(listing.id)}" aria-label="${savedListings.includes(listing.id) ? "Remove saved listing" : "Save listing"}" aria-pressed="${savedListings.includes(listing.id)}">${savedListings.includes(listing.id) ? "♥" : "♡"}</button></div>
      <div class="card-body"><p class="card-price">${escapeHtml(money(listing))}</p><h3 class="card-title">${escapeHtml(listing.title)}</h3><p class="card-location">${escapeHtml(listing.location)}</p><div class="card-meta">${details.length ? details.map(item => `<span>${escapeHtml(item)}</span>`).join("") : `<span>${escapeHtml(listing.size || listing.propertyType)}</span>`}</div>${whatsappUrl(listing) ? `<a class="whatsapp-link card-whatsapp" href="${escapeHtml(whatsappUrl(listing))}" target="_blank" rel="noopener noreferrer" data-action="whatsapp"><span aria-hidden="true">↗</span> Contact on WhatsApp</a>` : ""}</div>
    </article>`;
  }).join("");
}

async function loadListings() {
  listingsLoading = true;
  renderListings();
  try {
    const result = await apiRequest("/listings");
    const apiListings = result.listings.map(apiListing);
    const apiTitles = new Set(apiListings.map(listing => listing.title.toLowerCase()));
    const supplementalSamples = initialListings.filter(listing => !apiTitles.has(listing.title.toLowerCase()));
    listings = [...apiListings, ...supplementalSamples];
  } catch (error) {
    console.error("Could not load backend listings.", error);
    listings = initialListings;
    showToast(`Could not load shared listings. Showing sample listings instead. ${error.message}`);
  } finally {
    listingsLoading = false;
    renderListings();
  }
}

async function loadSavedListings() {
  if (!authToken) return;
  try {
    const result = await apiRequest("/saved-listings");
    const apiSavedIds = result.listings.map(listing => String(listing.id));
    const localSampleIds = savedListings.filter(id => String(id).startsWith("p-")).map(String);
    savedListings = [...new Set([...apiSavedIds, ...localSampleIds])];
    renderListings();
  } catch (error) {
    console.error("Could not load saved listings.", error);
    showToast(`Could not load your saved listings. ${error.message}`);
  }
}

function selectCategory(category) {
  if (!categoryConfig[category]) return;
  activeCategory = category;
  document.querySelectorAll(".search-tab").forEach(tab => {
    const selected = tab.dataset.category === category;
    tab.classList.toggle("active", selected);
    tab.setAttribute("aria-selected", String(selected));
  });
  $("#propertyType").value = "";
  $("#priceMax").value = "";
  renderListings();
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3000);
}

function openDialog(markup) {
  dialogContent.innerHTML = markup;
  if (!dialog.open) dialog.showModal();
}

function dialogHeader(kicker, title) {
  return `<div class="dialog-top"><div><span class="dialog-kicker">${escapeHtml(kicker)}</span><h2>${escapeHtml(title)}</h2></div><button class="dialog-close" type="button" data-action="close" aria-label="Close dialog">×</button></div>`;
}

function openAccount() {
  if (currentUser) {
    openDialog(`<div class="dialog-shell">${dialogHeader("YOUR PROPINET ACCOUNT", "Your profile")}
      <div class="dialog-note">Signed in as <strong>${escapeHtml(currentUser.name)}</strong> · ${escapeHtml(currentUser.email)}</div>
    <div class="admin-row-actions"><button class="button button-outline" data-action="saved-listings">Saved listings</button><button class="button button-outline" data-action="enquiries">My enquiries</button><button class="button button-outline" data-action="investment-orders">Investment orders</button><button class="button button-outline" data-action="cleaning-requests">Cleaning service requests</button><button class="button button-dark" data-action="logout">Log out</button></div></div>`);
    return;
  }
  openDialog(`<div class="dialog-shell">${dialogHeader("YOUR NEXT STEP STARTS HERE", "Join the network")}
    <div class="dialog-note">Create an account to save listings, submit opportunities and contact listing owners.</div>
    <form class="dialog-form" id="accountForm"><label class="form-field"><span>Full name</span><input name="name" autocomplete="name" placeholder="Your name" required /></label><label class="form-field"><span>Email address</span><input name="email" type="email" autocomplete="email" placeholder="you@example.com" required /></label>
    <label class="form-field"><span>I’m here as a</span><select name="role" required><option value="">Choose a role</option><option value="buyer">Buyer</option><option value="seller">Seller</option><option value="landlord">Landlord</option><option value="tenant">Tenant</option><option value="investor">Investor</option><option value="developer">Developer</option><option value="builder">Builder</option><option value="mechanic">Mechanic</option><option value="technician">Technician</option><option value="cleaner">Cleaner / cleaning business</option><option value="agent">Agent</option><option value="architect">Architect</option><option value="engineer">Engineer</option><option value="contractor">Contractor</option></select></label><label class="form-field"><span>Password</span><input name="password" type="password" autocomplete="new-password" minlength="8" placeholder="8 characters or more" required /></label>
    <button class="button button-dark dialog-submit" type="submit">Create account <span aria-hidden="true">↗</span></button></form>
    <div class="account-switch"><button class="text-link" data-action="login">Already have a profile? Log in</button></div></div>`);
}

function openLogin() {
  openDialog(`<div class="dialog-shell">${dialogHeader("WELCOME BACK", "Log in to PROPINET")}
    <div class="dialog-note">Sign in with the email and password registered to your account.</div>
    <form class="dialog-form" id="loginForm"><label class="form-field full"><span>Email address</span><input name="email" type="email" autocomplete="email" placeholder="you@example.com" required /></label><label class="form-field full"><span>Password</span><input name="password" type="password" autocomplete="current-password" required /></label><button class="button button-dark dialog-submit" type="submit">Continue <span aria-hidden="true">↗</span></button></form>
    <button class="text-link" data-action="account">New here? Create an account</button></div>`);
}

function openAdminLogin() {
  openDialog(`<div class="dialog-shell">${dialogHeader("AUTHORIZED ACCESS", "Administrator log in")}
    <div class="dialog-note">Use your administrator account credentials to review listings and reports.</div>
    <form class="dialog-form" id="adminLoginForm"><label class="form-field full"><span>Email address</span><input name="email" type="email" autocomplete="username" required /></label><label class="form-field full"><span>Password</span><input name="password" type="password" autocomplete="current-password" required /></label><button class="button button-dark dialog-submit" type="submit">Log in securely</button></form></div>`);
}

function openListingForm(type = "sale") {
  if (!requireLogin("Log in before submitting a listing.")) return;
  const defaultCategory = ["sale", "rent", "lease", "development", "vehicle", "machinery", "mechanic", "cleaning"].includes(type) ? type : "sale";
  openDialog(`<div class="dialog-shell">${dialogHeader("MAKE A CONNECTION", "Share an opportunity")}
    <div class="dialog-note">Submissions are reviewed before publication. No property transaction, service booking, or payment is processed here.</div>
    <form class="dialog-form" id="listingForm"><label class="form-field"><span>Listing category</span><select name="type" required><option value="sale" ${defaultCategory === "sale" ? "selected" : ""}>Property for sale</option><option value="rent" ${defaultCategory === "rent" ? "selected" : ""}>Property for rent</option><option value="lease" ${defaultCategory === "lease" ? "selected" : ""}>Property for lease</option><option value="development" ${defaultCategory === "development" ? "selected" : ""}>Builder, engineer or developer</option><option value="cleaning" ${defaultCategory === "cleaning" ? "selected" : ""}>Cleaning service</option><option value="vehicle" ${defaultCategory === "vehicle" ? "selected" : ""}>Vehicle owner / listing</option><option value="machinery" ${defaultCategory === "machinery" ? "selected" : ""}>Machinery owner / listing</option><option value="mechanic" ${defaultCategory === "mechanic" ? "selected" : ""}>Mechanic / technician</option></select></label><label class="form-field"><span>Property / service type</span><select name="propertyType" required><option>House</option><option>Apartment</option><option>Land</option><option>Commercial</option><option>Builder / developer</option><option>Engineer / architect</option><option>Cleaning service</option><option>Vehicle</option><option>Machinery</option><option>Mechanic / technician</option></select></label>
    <label class="form-field full"><span>Listing title</span><input name="title" placeholder="A clear, helpful title" required maxlength="90" /></label><label class="form-field"><span>Location</span><input name="location" placeholder="City, neighborhood" required /></label><label class="form-field"><span>Price (NGN, optional for services)</span><input name="price" type="number" min="0" step="1" placeholder="e.g. 25000000" /></label><label class="form-field"><span>Contact name</span><input name="owner" placeholder="Your name or business" required /></label><label class="form-field"><span>WhatsApp number</span><input name="contact" type="tel" placeholder="e.g. 08012345678 or +2348012345678" required /></label><label class="form-field full"><span>Photo URL (optional)</span><input name="image" type="url" placeholder="https://..." /></label><label class="form-field full"><span>Description</span><textarea name="description" placeholder="Share the details someone would need to know." required maxlength="1200"></textarea></label>
    <button class="button button-dark dialog-submit" type="submit">Submit for review <span aria-hidden="true">↗</span></button></form></div>`);
}

function renderListingDetail(listing) {
  const detailItems = propertyDetails(listing);
  openDialog(`<div class="dialog-shell">${dialogHeader(typeLabel(listing.type).toUpperCase(), listing.title)}
    <img class="detail-image" src="${escapeHtml(listing.image)}" alt="${escapeHtml(listing.title)}" /><div class="detail-topline"><div><p class="detail-price">${escapeHtml(money(listing))}</p><h3 class="detail-title">${escapeHtml(listing.title)}</h3><span class="card-location">${escapeHtml(listing.location)}</span></div><span class="card-badge ${listing.sample || (!listing.verified && !listing.sourceVerified) ? "pending" : ""}">${listing.external && listing.sourceVerified ? "Source reviewed" : listing.sample ? "Sample listing" : listing.verified ? "Verified listing" : "Under review"}</span></div>
    <div class="detail-meta">${detailItems.map(item => `<span>${escapeHtml(item)}</span>`).join("")}${!detailItems.length ? `<span>${escapeHtml(listing.propertyType)}</span>` : ""}</div><p class="detail-description">${escapeHtml(listing.description)}</p>${listing.external && listing.sourceUrl ? `<p class="dialog-footnote">Source reviewed by a Propinet administrator: <a href="${escapeHtml(listing.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(listing.sourceName)} ↗</a></p>` : ""}${whatsappUrl(listing) ? `<a class="button button-dark whatsapp-button" href="${escapeHtml(whatsappUrl(listing))}" target="_blank" rel="noopener noreferrer" data-action="whatsapp"><span aria-hidden="true">↗</span> Contact on WhatsApp</a>` : ""}<div class="dialog-note">${listing.sample ? "This is an illustrative sample listing. Confirm all details, ownership and availability independently." : "Independently confirm listing details, ownership, title documents, fees and availability before making any payment or commitment."}</div>
    ${listing.type === "cleaning" && listing.backend ? `<button class="button button-outline" data-action="cleaning-request" data-id="${escapeHtml(listing.id)}">Request cleaning service</button>` : ""}
    ${listing.external
      ? `<a class="button button-dark whatsapp-button" href="${escapeHtml(listing.sourceUrl)}" target="_blank" rel="noopener noreferrer">Visit original source listing ↗</a>`
      : `<form class="dialog-form" id="messageForm"><input type="hidden" name="listingId" value="${escapeHtml(listing.id)}" /><label class="form-field"><span>Your name</span><input name="name" required placeholder="Your name" value="${escapeHtml(currentUser?.name || "")}" /></label><label class="form-field"><span>Your email</span><input name="email" type="email" required placeholder="you@example.com" value="${escapeHtml(currentUser?.email || "")}" /></label><label class="form-field full"><span>Message to ${escapeHtml(listing.owner || "the listing contact")}</span><textarea name="message" required placeholder="I’d like to know more about this listing..."></textarea></label><button class="button button-dark dialog-submit" type="submit">Send enquiry <span aria-hidden="true">↗</span></button></form>`}
    <p class="dialog-footnote">Contact: <strong>${escapeHtml(listing.contact || "Not provided")}</strong>${listing.sample ? " · Sample contact number." : ""}</p><button class="text-link" data-action="report-listing" data-id="${escapeHtml(listing.id)}">Report this listing</button></div>`);
}

async function openListingDetail(id) {
  const listing = listings.find(item => String(item.id) === String(id));
  if (!listing) {
    showToast("This listing is no longer available.");
    return;
  }
  const requestId = ++detailRequestId;
  if (listing.backend && Number.isInteger(Number(id))) {
    openDialog(`<div class="dialog-shell">${dialogHeader("PROPERTY DETAILS", "Loading listing")}<p class="search-hint" role="status">Loading property details…</p></div>`);
    try {
      const result = await apiRequest(`/listings/${encodeURIComponent(id)}`);
      if (requestId !== detailRequestId || !dialog.open) return;
      renderListingDetail(apiListing(result.listing));
    } catch (error) {
      console.error("Could not load property details.", error);
      if (requestId !== detailRequestId || !dialog.open) return;
      showToast(`Could not refresh this listing. Showing available details. ${error.message}`);
      renderListingDetail(listing);
    }

    return;
  }
  renderListingDetail(listing);
}

function openSavedListings() {
  const saved = listings.filter(listing => savedListings.includes(String(listing.id)));
  const content = saved.length
    ? saved.map(listing => `<div class="admin-row" data-action="detail" data-id="${escapeHtml(listing.id)}"><div class="admin-row-main"><strong>${escapeHtml(listing.title)}</strong><small>${escapeHtml(listing.location)} · ${escapeHtml(money(listing))}</small></div><button class="mini-button" data-action="detail" data-id="${escapeHtml(listing.id)}">View</button></div>`).join("")
    : '<div class="admin-empty">You have not saved any listings yet.</div>';
  openDialog(`<div class="dialog-shell">${dialogHeader("YOUR PROPINET ACCOUNT", "Saved listings")}<div class="admin-list">${content}</div></div>`);
}

async function openInvestmentOrders() {
  if (!requireLogin("Log in to view your investment order requests.")) return;
  openDialog(`<div class="dialog-shell">${dialogHeader("YOUR PROPINET ACCOUNT", "Loading investment orders")}<p class="search-hint" role="status">Loading your order requests…</p></div>`);
  try {
    const result = await apiRequest("/investment-orders");
    const content = result.orders.length ? result.orders.map(order => `<div class="admin-row">
      <div class="admin-row-main"><strong>${escapeHtml(order.opportunityTitle)} · ${escapeHtml(order.status)}</strong>
        <small>₦${Number(order.amount).toLocaleString("en-NG")} · ${escapeHtml(new Date(order.createdAt).toLocaleString())}${order.message ? `<br />${escapeHtml(order.message)}` : ""}</small>
      </div>
      ${order.status === "submitted" ? `<button class="mini-button" data-action="cancel-investment-order" data-id="${order.id}">Cancel request</button>` : ""}
    </div>`).join("") : '<div class="admin-empty">You have not submitted any investment order requests.</div>';
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("YOUR PROPINET ACCOUNT", "Investment order requests")}
      <div class="dialog-note">Requests are non-binding and subject to review. An approved request is not an investment allocation. No payment or investment is processed by PROPINET.</div>
      <div class="admin-list">${content}</div>
    </div>`);
  } catch (error) {
    console.error("Could not load investment orders.", error);
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("YOUR PROPINET ACCOUNT", "Investment orders unavailable")}<div class="dialog-note">${escapeHtml(error.message)}</div></div>`);
  }
}

function openInvestmentOrder(opportunityId, minimumInvestment, title) {
  if (!requireLogin("Log in to submit an investment order request.")) return;
  const minimum = Number(minimumInvestment);
  openDialog(`<div class="dialog-shell">${dialogHeader("NON-BINDING REQUEST", "Request an investment allocation")}
    <div class="dialog-note">Your request for <strong>${escapeHtml(title)}</strong> will reserve target capacity while pending review. Approval is not an investment commitment or allocation. No funds or payments are accepted here.</div>
    <form class="dialog-form" id="investmentOrderForm">
      <input type="hidden" name="opportunityId" value="${escapeHtml(opportunityId)}" />
      <label class="form-field full"><span>Requested amount (NGN; minimum ₦${minimum.toLocaleString("en-NG")})</span><input name="amount" type="number" min="${minimum}" step="1" value="${minimum}" required /></label>
      <label class="form-field full"><span>Message (optional)</span><textarea name="message" maxlength="1000"></textarea></label>
      <button class="button button-dark dialog-submit" type="submit">Submit non-binding request</button>
    </form>
  </div>`);
}

function adminRows(tab) {
  const dashboardUsers = adminDashboard?.users || [];
  const dashboardMessages = adminDashboard?.messages || [];
  const dashboardReports = adminDashboard?.reports || [];
  const investmentOpportunities = adminDashboard?.investmentOpportunities || [];
  const investmentOrders = adminDashboard?.investmentOrders || [];
  if (tab === "users") {
    return dashboardUsers.length ? dashboardUsers.map(user => `<div class="admin-row"><div class="admin-row-main"><strong>${escapeHtml(user.name)}</strong><small>${escapeHtml(user.email)} · ${escapeHtml(user.role)}</small></div><div class="admin-row-actions">${user.id === currentUser?.id ? "" : `<button class="mini-button" data-action="remove-user" data-id="${escapeHtml(user.id)}">Remove</button>`}</div></div>`).join("") : `<div class="admin-empty">No registered users.</div>`;
  }
  if (tab === "messages") {
    return dashboardMessages.length ? [...dashboardMessages].reverse().map(message => `<div class="admin-row"><div class="admin-row-main"><strong>${escapeHtml(message.listingTitle || `Listing #${message.listing_id}`)}</strong><small>${escapeHtml(message.sender_name)} · ${escapeHtml(message.sender_email)} · ${escapeHtml(new Date(message.created_at).toLocaleDateString())}<br />${escapeHtml(message.message)}</small></div></div>`).join("") : `<div class="admin-empty">No enquiries yet. Messages sent from listing details will appear here.</div>`;
  }
  if (tab === "reports") {
    return dashboardReports.length ? dashboardReports.map(report => `<div class="admin-row"><div class="admin-row-main"><strong>${escapeHtml(report.reason)}</strong><small>${escapeHtml(report.listingTitle || (report.listing_id ? `Listing #${report.listing_id}` : "General concern"))} · ${escapeHtml(report.email || "Visitor report")}</small></div><span class="result-count">${escapeHtml(new Date(report.created_at).toLocaleDateString())}</span></div>`).join("") : `<div class="admin-empty">No listing reports. Reports sent from the detail view will appear here.</div>`;
  }
  if (tab === "opportunities") {
    const pending = investmentOpportunities.filter(opportunity => opportunity.status === "pending");
    return pending.length ? pending.map(opportunity => `<div class="admin-row"><div class="admin-row-main"><strong>${escapeHtml(opportunity.title)}</strong><small>${escapeHtml(opportunity.location)} · ${escapeHtml(opportunity.investment_type)} · Minimum ₦${Number(opportunity.minimum_investment).toLocaleString("en-NG")}${opportunity.is_external ? ` · Source: ${escapeHtml(opportunity.source_name || "not named")}` : ""}</small></div><div class="admin-row-actions"><button class="mini-button approve" data-action="approve-opportunity" data-id="${opportunity.id}">Review &amp; publish</button></div></div>`).join("") : '<div class="admin-empty">No investment opportunities are waiting for review.</div>';
  }
  if (tab === "orders") {
    const submitted = investmentOrders.filter(order => order.status === "submitted");
    return submitted.length ? submitted.map(order => `<div class="admin-row">
      <div class="admin-row-main"><strong>${escapeHtml(order.opportunityTitle)} · ₦${Number(order.amount).toLocaleString("en-NG")}</strong>
        <small>${escapeHtml(order.userName)} · ${escapeHtml(order.userEmail)} · ${escapeHtml(new Date(order.created_at).toLocaleDateString())}${order.message ? `<br />${escapeHtml(order.message)}` : ""}</small>
      </div><div class="admin-row-actions"><button class="mini-button approve" data-action="review-investment-order" data-status="approved" data-id="${order.id}">Approve request</button><button class="mini-button" data-action="review-investment-order" data-status="declined" data-id="${order.id}">Decline</button></div>
    </div>`).join("") : '<div class="admin-empty">No submitted investment order requests are awaiting review.</div>';
  }
  const review = adminDashboard?.listings || [];
  return review.length ? review.map(listing => `<div class="admin-row"><div class="admin-row-main"><strong>${escapeHtml(listing.title)}</strong><small>${escapeHtml(listing.location)} · ${escapeHtml(typeLabel(listing.type))} · ${listing.sample ? "Sample only" : listing.verified ? "Verified" : listing.status === "removed" ? "Removed" : "Awaiting review"}</small></div><div class="admin-row-actions">${listing.verified || listing.sample || listing.status === "removed" ? "" : `<button class="mini-button approve" data-action="approve" data-id="${escapeHtml(listing.id)}">Verify</button>`}${listing.status === "removed" ? "" : `<button class="mini-button" data-action="remove-listing" data-id="${escapeHtml(listing.id)}">Remove</button>`}</div></div>`).join("") : `<div class="admin-empty">No listings to review.</div>`;
}

function renderAdminDashboard(tab) {
  activeAdminTab = tab;
  const stats = adminDashboard.stats;
  openDialog(`<div class="dialog-shell">${dialogHeader("PROPINET GLOBAL · ADMIN", "Admin dashboard")}
    <div class="admin-stat-grid"><div class="admin-stat"><strong>${stats.activeListings}</strong><span>Active listings</span></div><div class="admin-stat"><strong>${stats.pendingListings}</strong><span>Awaiting review</span></div><div class="admin-stat"><strong>${stats.totalMessages}</strong><span>Enquiries</span></div></div>
    <div class="admin-tabs" role="tablist"><button class="admin-tab ${tab === "listings" ? "active" : ""}" data-action="admin-tab" data-tab="listings" role="tab" aria-selected="${tab === "listings"}">Listings</button><button class="admin-tab ${tab === "opportunities" ? "active" : ""}" data-action="admin-tab" data-tab="opportunities" role="tab" aria-selected="${tab === "opportunities"}">Investment opportunities (${stats.pendingInvestmentOpportunities || 0})</button><button class="admin-tab ${tab === "orders" ? "active" : ""}" data-action="admin-tab" data-tab="orders" role="tab" aria-selected="${tab === "orders"}">Order requests (${stats.pendingInvestmentOrders || 0})</button><button class="admin-tab ${tab === "users" ? "active" : ""}" data-action="admin-tab" data-tab="users" role="tab" aria-selected="${tab === "users"}">Users (${stats.totalUsers})</button><button class="admin-tab ${tab === "messages" ? "active" : ""}" data-action="admin-tab" data-tab="messages" role="tab" aria-selected="${tab === "messages"}">Messages (${stats.totalMessages})</button><button class="admin-tab ${tab === "reports" ? "active" : ""}" data-action="admin-tab" data-tab="reports" role="tab" aria-selected="${tab === "reports"}">Reports (${stats.totalReports})</button></div>
    <div class="admin-list">${adminRows(tab)}</div></div>`);
}

function opportunityRow(opportunity) {
  const source = opportunity.external
    ? `<a href="${escapeHtml(opportunity.sourceUrl)}" target="_blank" rel="noopener noreferrer">Source: ${escapeHtml(opportunity.sourceName)} ↗</a>`
    : `Submitted by a Propinet member`;
  return `<article class="opportunity-row">
    <div class="detail-topline"><div><span class="section-kicker">${escapeHtml(opportunity.investmentType.replaceAll("-", " "))}</span><h3>${escapeHtml(opportunity.title)}</h3></div><span class="card-badge">${opportunity.sourceVerified ? "Reviewed source" : "Reviewed listing"}</span></div>
    <p class="card-location">${escapeHtml(opportunity.location)}</p>
    <p>${escapeHtml(opportunity.description)}</p>
    <div class="card-meta"><span>Minimum: ₦${Number(opportunity.minimumInvestment).toLocaleString("en-NG")}</span>${opportunity.targetAmount ? `<span>Target: ₦${Number(opportunity.targetAmount).toLocaleString("en-NG")}</span>` : ""}${opportunity.expectedReturn ? `<span>Indicative return: ${escapeHtml(opportunity.expectedReturn)}</span>` : ""}</div>
    <p class="dialog-footnote">${escapeHtml(opportunity.riskDisclosure)}</p>
    <p class="dialog-footnote">${source}</p>
    <div class="business-actions"><button class="button button-dark" data-action="investment-order" data-id="${escapeHtml(opportunity.id)}" data-minimum="${escapeHtml(opportunity.minimumInvestment)}" data-title="${escapeHtml(opportunity.title)}">Request allocation (no payment)</button><button class="button button-outline" data-action="investment-interest" data-id="${escapeHtml(opportunity.id)}">Register interest</button></div>
  </article>`;
}

async function openInvestments() {
  openDialog(`<div class="dialog-shell">${dialogHeader("PROPERTY INVESTMENT", "Loading opportunities")}<p class="search-hint" role="status">Loading reviewed opportunities…</p></div>`);
  try {
    const result = await apiRequest("/investment-opportunities");
    const opportunities = result.opportunities || [];
    const content = opportunities.length
      ? opportunities.map(opportunityRow).join("")
      : '<div class="admin-empty">There are no reviewed investment opportunities yet. You can submit an opportunity for administrator review.</div>';
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("PROPERTY INVESTMENT", "Investment opportunities")}
      <div class="dialog-note">Listing an opportunity or registering interest does not create an investment, promise returns, or transfer funds. Review source documents, legal terms, and risks independently.</div>
      <div class="business-list">${content}</div>
      <div class="business-actions"><button class="button button-dark" data-action="investment-create">Submit an opportunity</button><button class="button button-outline" data-action="investor-alerts">Manage investor alerts</button>${currentUser?.isAdmin ? '<button class="button button-outline" data-action="external-investment-create">Add reviewed external opportunity</button><button class="button button-outline" data-action="external-property-create">Add reviewed external property</button>' : ""}</div>
    </div>`);
  } catch (error) {
    console.error("Could not load investment opportunities.", error);
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("PROPERTY INVESTMENT", "Opportunities unavailable")}<div class="dialog-note">${escapeHtml(error.message)} The app has not reported any opportunities as available.</div><button class="button button-outline" data-action="investments">Try again</button></div>`);
  }
}

function openInvestmentForm(external = false) {
  if (!requireLogin(external ? "Log in as an administrator to add an external opportunity." : "Log in to submit an investment opportunity.")) return;
  if (external && !currentUser?.isAdmin) {
    showToast("Administrator access is required to add an external opportunity.");
    return;
  }
  const formId = external ? "externalInvestmentForm" : "investmentForm";
  openDialog(`<div class="dialog-shell">${dialogHeader(external ? "SOURCE REVIEW · ADMIN" : "INVESTMENT OPPORTUNITY", external ? "Add a reviewed external opportunity" : "Submit an investment opportunity")}
    <div class="dialog-note">${external ? "Only publish an external opportunity after checking its source and current terms. PROPINET does not fetch or independently validate third-party data." : "Submissions remain unpublished until administrator review. No funds or payments are accepted through this form."}</div>
    <form class="dialog-form" id="${formId}">
      ${external ? '<label class="form-field"><span>Source name</span><input name="sourceName" required maxlength="120" /></label><label class="form-field"><span>Source URL (HTTPS)</span><input name="sourceUrl" type="url" required placeholder="https://…" /></label>' : ""}
      <label class="form-field full"><span>Opportunity title</span><input name="title" required maxlength="120" /></label>
      <label class="form-field"><span>Investment type</span><select name="investmentType" required><option value="equity">Property equity</option><option value="rental-income">Rental income</option><option value="development">Development</option><option value="land">Land</option><option value="other">Other</option></select></label>
      <label class="form-field"><span>Location</span><input name="location" required maxlength="160" /></label>
      <label class="form-field"><span>Minimum investment (NGN)</span><input name="minimumInvestment" type="number" min="1" step="1" required /></label>
      <label class="form-field"><span>Target amount (NGN, optional)</span><input name="targetAmount" type="number" min="0" step="1" /></label>
      <label class="form-field full"><span>Indicative return (optional; not guaranteed)</span><input name="expectedReturn" maxlength="160" /></label>
      <label class="form-field full"><span>Description</span><textarea name="description" required maxlength="3000"></textarea></label>
      <label class="form-field full"><span>Risks and important disclosures</span><textarea name="riskDisclosure" required maxlength="2000" placeholder="Describe material risks, fees, liquidity and that returns are not guaranteed."></textarea></label>
      <button class="button button-dark dialog-submit" type="submit">${external ? "Publish reviewed source" : "Submit for review"}</button>
    </form>
  </div>`);
}

function openExternalPropertyForm() {
  if (!requireLogin("Log in as an administrator to add an external property.")) return;
  if (!currentUser?.isAdmin) {
    showToast("Administrator access is required to add an external property.");
    return;
  }
  openDialog(`<div class="dialog-shell">${dialogHeader("SOURCE REVIEW · ADMIN", "Add a reviewed external property")}
    <div class="dialog-note">Add only after reviewing the source and current price. PROPINET does not fetch or independently validate third-party data. The source attribution and price must be checked again before any decision.</div>
    <form class="dialog-form" id="externalPropertyForm">
      <label class="form-field full"><span>Listing title</span><input name="title" required maxlength="120" /></label>
      <label class="form-field"><span>Listing type</span><select name="type" required><option value="sale">For sale</option><option value="rent">For rent</option><option value="lease">For lease</option></select></label>
      <label class="form-field"><span>Property type</span><input name="propertyType" required maxlength="100" /></label>
      <label class="form-field"><span>Location</span><input name="location" required maxlength="160" /></label>
      <label class="form-field"><span>Current price (NGN)</span><input name="price" type="number" min="1" step="1" required /></label>
      <label class="form-field"><span>Size or key details</span><input name="size" maxlength="100" /></label>
      <label class="form-field"><span>Source name</span><input name="sourceName" required maxlength="120" /></label>
      <label class="form-field"><span>Source URL (HTTPS)</span><input name="sourceUrl" type="url" required placeholder="https://…" /></label>
      <label class="form-field full"><span>Description</span><textarea name="description" required maxlength="3000"></textarea></label>
      <label class="form-field full"><span>Image URL (optional)</span><input name="image" type="url" /></label>
      <button class="button button-dark dialog-submit" type="submit">Publish reviewed listing</button>
    </form>
  </div>`);
}

async function openInvestorAlerts() {
  if (!requireLogin("Log in to manage investor alerts.")) return;
  openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR TOOLS", "Loading alert preferences")}<p class="search-hint" role="status">Loading your settings…</p></div>`);
  try {
    const result = await apiRequest("/investor-alerts");
    const alerts = result.alerts;
    const checks = [
      ["equity", "Property equity"], ["rental-income", "Rental income"],
      ["development", "Development"], ["land", "Land"], ["other", "Other"],
      ["property", "Reviewed property listings"]
    ].map(([value, label]) => `<label class="check-field"><input type="checkbox" name="investmentTypes" value="${value}" ${alerts.investmentTypes.includes(value) ? "checked" : ""} /> ${label}</label>`).join("");
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR TOOLS", "Investment alerts")}
      <div class="dialog-note">Email delivery requires configured Resend credentials and a verified sender on the API host. Alerts are sent only for reviewed, published external opportunities and property listings that match your filters.</div>
      <form class="dialog-form" id="investorAlertsForm">
        <label class="form-field full"><span>Locations (comma-separated; blank means any)</span><input name="locations" value="${escapeHtml(alerts.locations.join(", "))}" maxlength="500" /></label>
        <fieldset class="form-field full"><legend>Investment types</legend><div class="check-grid">${checks}</div></fieldset>
        <label class="form-field"><span>Minimum amount (NGN)</span><input name="minimumInvestment" type="number" min="0" value="${alerts.minimumInvestment ?? ""}" /></label>
        <label class="form-field"><span>Maximum amount (NGN)</span><input name="maximumInvestment" type="number" min="0" value="${alerts.maximumInvestment ?? ""}" /></label>
        <label class="check-field full"><input name="emailEnabled" type="checkbox" ${alerts.emailEnabled ? "checked" : ""} /> Email me matching opportunities</label>
        <button class="button button-dark dialog-submit" type="submit">Save alert preferences</button>
      </form>
    </div>`);
  } catch (error) {
    console.error("Could not load investor alert preferences.", error);
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR TOOLS", "Alerts unavailable")}<div class="dialog-note">${escapeHtml(error.message)}</div></div>`);
  }
}

function renderGroups(groups) {
  const content = groups.length ? groups.map(group => `<div class="admin-row">
    <div class="admin-row-main"><strong>${escapeHtml(group.name)}</strong><small>${escapeHtml(group.focus)} · ${escapeHtml(group.location || "All locations")} · ${group.member_count} members<br />${escapeHtml(group.description)}</small></div>
    <div class="admin-row-actions">${group.is_member ? `<button class="mini-button" data-action="group-view" data-id="${group.id}">Open</button>` : `<button class="mini-button approve" data-action="group-join" data-id="${group.id}">Join</button>`}</div>
  </div>`).join("") : '<div class="admin-empty">No investor groups yet. Create one to start a focused discussion.</div>';
  openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR COMMUNITY", "Investor groups")}
    <div class="dialog-note">Groups provide discussion and member voting only. They do not hold funds, provide regulated advice, or execute investments.</div>
    <div class="admin-list">${content}</div>
    <button class="button button-dark dialog-submit" data-action="group-create">Create an investor group</button>
  </div>`);
}

async function openGroups() {
  if (!requireLogin("Log in to access investor groups.")) return;
  openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR COMMUNITY", "Loading groups")}<p class="search-hint" role="status">Loading investor groups…</p></div>`);
  try {
    const result = await apiRequest("/investor-groups");
    if (dialog.open) renderGroups(result.groups);
  } catch (error) {
    console.error("Could not load investor groups.", error);
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR COMMUNITY", "Groups unavailable")}<div class="dialog-note">${escapeHtml(error.message)}</div></div>`);
  }
}

function openGroupForm() {
  openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR COMMUNITY", "Create a group")}
    <form class="dialog-form" id="groupForm"><label class="form-field full"><span>Group name</span><input name="name" required maxlength="100" /></label><label class="form-field"><span>Investment focus</span><input name="focus" required maxlength="100" placeholder="e.g. Residential development" /></label><label class="form-field"><span>Location (optional)</span><input name="location" maxlength="120" /></label><label class="form-field full"><span>Purpose and membership description</span><textarea name="description" required maxlength="2000"></textarea></label><button class="button button-dark dialog-submit" type="submit">Create group</button></form>
  </div>`);
}

async function openGroup(groupId) {
  openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR COMMUNITY", "Loading group")}<p class="search-hint" role="status">Loading discussions and proposals…</p></div>`);
  try {
    const result = await apiRequest(`/investor-groups/${encodeURIComponent(groupId)}`);
    const posts = result.posts.length ? result.posts.map(post => `<div class="admin-row"><div class="admin-row-main"><strong>${escapeHtml(post.author_name)}</strong><small>${escapeHtml(post.body)} · ${escapeHtml(new Date(post.created_at).toLocaleString())}</small></div></div>`).join("") : '<div class="admin-empty">No discussion yet.</div>';
    const proposals = result.proposals.length ? result.proposals.map(proposal => {
      const canClose = Number(currentUser?.id) === Number(proposal.author_id)
        || Number(currentUser?.id) === Number(result.group.owner_id);
      return `<article class="opportunity-row"><h3>${escapeHtml(proposal.title)}</h3><p>${escapeHtml(proposal.description)}</p><p class="card-meta">Proposed by ${escapeHtml(proposal.author_name)} · ${proposal.amount ? `₦${Number(proposal.amount).toLocaleString("en-NG")}` : "Amount not specified"} · Support ${proposal.support_votes || 0} / Oppose ${proposal.oppose_votes || 0}</p>${proposal.status === "open" ? `<div class="admin-row-actions"><button class="mini-button ${proposal.my_vote === "support" ? "approve" : ""}" data-action="proposal-vote" data-vote="support" data-id="${proposal.id}">Support</button><button class="mini-button ${proposal.my_vote === "oppose" ? "approve" : ""}" data-action="proposal-vote" data-vote="oppose" data-id="${proposal.id}">Oppose</button>${canClose ? `<button class="mini-button" data-action="proposal-close" data-id="${proposal.id}">Close voting</button>` : ""}</div>` : `<p class="dialog-footnote">Vote result: ${proposal.status === "approved" ? "Approved by majority of votes cast." : "Not approved by majority of votes cast."} This records group preference only.</p>`}</article>`;
    }).join("") : '<div class="admin-empty">No proposals have been raised.</div>';
    if (!dialog.open) return;
    openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR GROUP", result.group.name)}
      <p class="dialog-note">${escapeHtml(result.group.focus)} · ${escapeHtml(result.group.location || "All locations")}<br />${escapeHtml(result.group.description)}</p>
      <h3>Proposals and votes</h3><div class="business-list">${proposals}</div>
      <form class="dialog-form business-form" id="proposalForm"><input type="hidden" name="groupId" value="${result.group.id}" /><label class="form-field full"><span>Proposal title</span><input name="title" required maxlength="140" /></label><label class="form-field"><span>Proposed amount (NGN, optional)</span><input name="amount" type="number" min="0" /></label><label class="form-field full"><span>Proposal details</span><textarea name="description" required maxlength="3000"></textarea></label><button class="button button-outline dialog-submit" type="submit">Open proposal for member vote</button></form>
      <h3>Discussion</h3><div class="admin-list">${posts}</div>
      <form class="dialog-form business-form" id="groupPostForm"><input type="hidden" name="groupId" value="${result.group.id}" /><label class="form-field full"><span>Post to the group</span><textarea name="body" required maxlength="2000"></textarea></label><button class="button button-dark dialog-submit" type="submit">Post discussion</button></form>
      <p class="dialog-footnote">A vote records a member preference only. No funds are collected or invested by the platform.</p>
    </div>`);
  } catch (error) {
    console.error("Could not load investor group.", error);
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("INVESTOR GROUP", "Unable to open group")}<div class="dialog-note">${escapeHtml(error.message)}</div><button class="button button-outline" data-action="groups">Back to groups</button></div>`);
  }
}

function openCleaningRequest(listingId) {
  if (!requireLogin("Log in to request a cleaning service.")) return;
  openDialog(`<div class="dialog-shell">${dialogHeader("CLEANING SERVICES", "Request a service")}
    <div class="dialog-note">This sends a request to the listed provider. It does not confirm availability, create a booking, or process payment.</div>
    <form class="dialog-form" id="cleaningRequestForm"><input type="hidden" name="listingId" value="${escapeHtml(listingId)}" /><label class="form-field"><span>Preferred date (optional)</span><input name="requestedDate" type="date" /></label><label class="form-field"><span>Service location</span><input name="location" required maxlength="160" /></label><label class="form-field full"><span>What needs cleaning?</span><textarea name="details" required maxlength="2000"></textarea></label><button class="button button-dark dialog-submit" type="submit">Send service request</button></form>
  </div>`);
}

async function openCleaningRequests() {
  if (!requireLogin("Log in to view cleaning service requests.")) return;
  openDialog(`<div class="dialog-shell">${dialogHeader("CLEANING SERVICES", "Loading service requests")}<p class="search-hint" role="status">Loading your requests…</p></div>`);
  try {
    const result = await apiRequest("/cleaning-requests");
    const content = result.requests.length ? result.requests.map(request => {
      const isProvider = Number(request.provider_id) === Number(currentUser?.id);
      return `<div class="admin-row"><div class="admin-row-main"><strong>${escapeHtml(request.service_title)} · ${escapeHtml(request.status)}</strong><small>${isProvider ? `From ${escapeHtml(request.requester_name)}` : "Your request"} · ${escapeHtml(request.location)}${request.requested_date ? ` · ${escapeHtml(request.requested_date)}` : ""}<br />${escapeHtml(request.details)}</small></div>${isProvider && request.status === "requested" ? `<div class="admin-row-actions"><button class="mini-button approve" data-action="cleaning-request-status" data-status="acknowledged" data-id="${request.id}">Acknowledge</button><button class="mini-button" data-action="cleaning-request-status" data-status="declined" data-id="${request.id}">Decline</button></div>` : ""}</div>`;
    }).join("") : '<div class="admin-empty">No cleaning service requests are associated with your account.</div>';
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("CLEANING SERVICES", "Service requests")}
      <div class="dialog-note">Acknowledging a request does not reserve a time or process payment. The customer and provider must confirm service details directly.</div>
      <div class="admin-list">${content}</div>
    </div>`);
  } catch (error) {
    console.error("Could not load cleaning service requests.", error);
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("CLEANING SERVICES", "Requests unavailable")}<div class="dialog-note">${escapeHtml(error.message)}</div></div>`);
  }
}

async function openEnquiries() {
  if (!requireLogin("Log in to view your enquiries.")) return;
  openDialog(`<div class="dialog-shell">${dialogHeader("PROPERTY ENQUIRIES", "Loading enquiries")}<p class="search-hint" role="status">Loading your inbox and sent enquiries…</p></div>`);
  try {
    const result = await apiRequest("/messages");
    const rows = result.messages.length ? result.messages.map(message => {
      const received = message.direction === "received";
      const contactName = received ? message.senderName : message.ownerName;
      const contactEmail = received ? message.senderEmail : message.ownerEmail;
      const contactLabel = received ? "From" : "To";
      const status = message.status[0].toUpperCase() + message.status.slice(1);
      const actions = received && message.status !== "closed"
        ? `<div class="admin-row-actions"><a class="mini-button" href="mailto:${encodeURIComponent(contactEmail)}?subject=${encodeURIComponent(`Re: ${message.listingTitle}`)}">Email sender</a>${message.status === "new" ? `<button class="mini-button approve" data-action="message-status" data-status="responded" data-id="${message.id}">Mark responded</button>` : ""}<button class="mini-button" data-action="message-status" data-status="closed" data-id="${message.id}">Close</button></div>`
        : "";
      return `<article class="admin-row enquiry-row"><div class="admin-row-main"><strong>${escapeHtml(message.listingTitle)} · ${escapeHtml(status)}</strong><small>${contactLabel} ${escapeHtml(contactName)}${contactEmail ? ` · ${escapeHtml(contactEmail)}` : ""} · ${escapeHtml(new Date(message.createdAt).toLocaleString())}</small><p class="enquiry-message">${escapeHtml(message.message)}</p></div>${actions}</article>`;
    }).join("") : '<div class="admin-empty">No enquiries yet. When someone contacts you about a listing, it will appear here.</div>';
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("PROPERTY ENQUIRIES", "My enquiries")}
      <div class="dialog-note">Received enquiries can be followed up by email and marked responded or closed. Status tracking does not send a reply on your behalf.</div>
      <div class="admin-list">${rows}</div>
    </div>`);
  } catch (error) {
    console.error("Could not load property enquiries.", error);
    if (dialog.open) openDialog(`<div class="dialog-shell">${dialogHeader("PROPERTY ENQUIRIES", "Enquiries unavailable")}<div class="dialog-note">${escapeHtml(error.message)}</div></div>`);
  }
}

async function openAdmin(tab = "listings") {
  if (!authToken || !currentUser?.isAdmin) {
    openAdminLogin();
    return;
  }
  openDialog(`<div class="dialog-shell">${dialogHeader("PROPINET GLOBAL · ADMIN", "Loading dashboard")}<p class="search-hint" role="status">Loading moderation data…</p></div>`);
  try {
    adminDashboard = await apiRequest("/admin/dashboard");
    renderAdminDashboard(tab);
  } catch (error) {
    console.error("Could not load the admin dashboard.", error);
    if (error.message.includes("token") || error.message.includes("Authentication")) clearSession();
    showToast(`Could not load the admin dashboard. ${error.message}`);
    if (dialog.open) openLogin();
  }
}

async function refreshAdmin(tab = activeAdminTab) {
  adminDashboard = await apiRequest("/admin/dashboard");
  renderAdminDashboard(tab);
}

async function handleSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form).entries());
  const submitButton = form.querySelector('button[type="submit"]');
  const originalLabel = submitButton?.innerHTML;
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = "Please wait…";
  }
  try {
    if (form.id === "accountForm") {
      const session = await apiRequest("/auth/register", {
        method: "POST",
        body: JSON.stringify({
          name: values.name.trim(),
          email: values.email.trim(),
          password: values.password,
          role: values.role
        })
      });
      persistSession(session);
      dialog.close();
      await loadSavedListings();
      showToast(`Welcome to PROPINET GLOBAL, ${session.user.name.split(" ")[0]}.`);
    } else if (form.id === "loginForm" || form.id === "adminLoginForm") {
      const session = await apiRequest("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: values.email.trim(), password: values.password })
      });
      if (form.id === "adminLoginForm" && !session.user.isAdmin) {
        throw new Error("This account does not have administrator access.");
      }
      persistSession(session);
      dialog.close();
      await loadSavedListings();
      if (session.user.isAdmin && form.id === "adminLoginForm") {
        await openAdmin();
      } else {
        showToast(`Welcome back, ${session.user.name.split(" ")[0]}.`);
      }
    } else if (form.id === "listingForm") {
      if (!requireLogin("Log in before submitting a listing.")) return;
      const result = await apiRequest("/listings", {
        method: "POST",
        body: JSON.stringify({
          title: values.title.trim(),
          type: values.type,
          propertyType: values.propertyType,
          location: values.location.trim(),
          price: Number(values.price) || 0,
          description: values.description.trim(),
          image: values.image.trim(),
          owner: values.owner.trim(),
          contact: values.contact.trim()
        })
      });
      dialog.close();
      const category = { sale: "buy", rent: "rent", lease: "lease", development: "develop", cleaning: "cleaning", vehicle: "marketplace", machinery: "marketplace", mechanic: "marketplace" }[values.type];
      selectCategory(category);
      document.querySelector("#properties").scrollIntoView({ behavior: "smooth" });
      showToast(result.message || "Submitted. This listing is awaiting admin review.");
    } else if (form.id === "messageForm") {
      const listing = listings.find(item => String(item.id) === String(values.listingId));
      if (listing?.sample && !listing.backend) {
        const message = { id: `m-${Date.now()}`, listingId: values.listingId, listingTitle: listing.title, name: values.name.trim(), email: values.email.trim(), message: values.message.trim(), createdAt: new Date().toISOString() };
        const nextMessages = [...messages, message];
        if (!writeStore(STORAGE.messages, nextMessages)) return;
        messages = nextMessages;
        dialog.close();
        showToast("Enquiry saved in this browser for this sample listing.");
      } else {
        if (!requireLogin("Log in to send an enquiry.")) return;
        const result = await apiRequest("/messages", {
          method: "POST",
          body: JSON.stringify({
            listingId: Number(values.listingId),
            message: values.message.trim()
          })
        });
        dialog.close();
        showToast(result.message || "Enquiry sent.");
      }
    } else if (form.id === "reportForm") {
      if (!requireLogin("Log in to submit a report.")) return;
      const rawListingId = Number(values.listingId);
      const result = await apiRequest("/reports", {
        method: "POST",
        body: JSON.stringify({
          listingId: Number.isInteger(rawListingId) && rawListingId > 0 ? rawListingId : null,
          listingTitle: values.listingTitle || "",
          reason: values.reason,
          email: values.email.trim()
        })
      });
      dialog.close();
      showToast(result.message || "Report submitted.");
    } else if (form.id === "investmentOrderForm") {
      if (!requireLogin("Log in to submit an investment order request.")) return;
      const result = await apiRequest(`/investment-opportunities/${encodeURIComponent(values.opportunityId)}/orders`, {
        method: "POST",
        body: JSON.stringify({
          amount: Number(values.amount),
          message: values.message.trim()
        })
      });
      dialog.close();
      showToast(result.message);
    } else if (form.id === "investmentForm" || form.id === "externalInvestmentForm") {
      if (!requireLogin("Log in to submit an investment opportunity.")) return;
      const external = form.id === "externalInvestmentForm";
      if (external && !currentUser?.isAdmin) throw new Error("Administrator access is required.");
      const payload = {
        title: values.title.trim(),
        description: values.description.trim(),
        location: values.location.trim(),
        investmentType: values.investmentType,
        minimumInvestment: Number(values.minimumInvestment),
        targetAmount: values.targetAmount ? Number(values.targetAmount) : null,
        expectedReturn: values.expectedReturn.trim(),
        riskDisclosure: values.riskDisclosure.trim(),
        ...(external ? { sourceName: values.sourceName.trim(), sourceUrl: values.sourceUrl.trim() } : {})
      };
      const result = await apiRequest(
        external ? "/admin/external-investment-opportunities" : "/investment-opportunities",
        { method: "POST", body: JSON.stringify(payload) }
      );
      dialog.close();
      showToast(result.message);
    } else if (form.id === "externalPropertyForm") {
      if (!requireLogin("Log in as an administrator to add an external property.")) return;
      if (!currentUser?.isAdmin) throw new Error("Administrator access is required.");
      const result = await apiRequest("/admin/external-property-listings", {
        method: "POST",
        body: JSON.stringify({
          title: values.title.trim(),
          type: values.type,
          propertyType: values.propertyType.trim(),
          location: values.location.trim(),
          price: Number(values.price),
          currency: "NGN",
          size: values.size.trim(),
          sourceName: values.sourceName.trim(),
          sourceUrl: values.sourceUrl.trim(),
          description: values.description.trim(),
          image: values.image.trim()
        })
      });
      dialog.close();
      await loadListings();
      showToast(result.message);
    } else if (form.id === "investorAlertsForm") {
      if (!requireLogin("Log in to manage investor alerts.")) return;
      const result = await apiRequest("/investor-alerts", {
        method: "PUT",
        body: JSON.stringify({
          locations: values.locations.split(",").map(value => value.trim()).filter(Boolean),
          investmentTypes: [...form.querySelectorAll('input[name="investmentTypes"]:checked')].map(input => input.value),
          minimumInvestment: values.minimumInvestment ? Number(values.minimumInvestment) : null,
          maximumInvestment: values.maximumInvestment ? Number(values.maximumInvestment) : null,
          emailEnabled: form.elements.emailEnabled.checked
        })
      });
      dialog.close();
      showToast(result.message);
    } else if (form.id === "groupForm") {
      if (!requireLogin("Log in to create an investor group.")) return;
      const result = await apiRequest("/investor-groups", {
        method: "POST",
        body: JSON.stringify({
          name: values.name.trim(),
          focus: values.focus.trim(),
          location: values.location.trim(),
          description: values.description.trim()
        })
      });
      showToast(result.message);
      await openGroup(result.group.id);
    } else if (form.id === "groupPostForm") {
      const result = await apiRequest(`/investor-groups/${encodeURIComponent(values.groupId)}/posts`, {
        method: "POST",
        body: JSON.stringify({ body: values.body.trim() })
      });
      showToast(result.message);
      await openGroup(values.groupId);
    } else if (form.id === "proposalForm") {
      const result = await apiRequest(`/investor-groups/${encodeURIComponent(values.groupId)}/proposals`, {
        method: "POST",
        body: JSON.stringify({
          title: values.title.trim(),
          description: values.description.trim(),
          amount: values.amount ? Number(values.amount) : null
        })
      });
      showToast(result.message);
      await openGroup(values.groupId);
    } else if (form.id === "cleaningRequestForm") {
      if (!requireLogin("Log in to request a cleaning service.")) return;
      const result = await apiRequest("/cleaning-requests", {
        method: "POST",
        body: JSON.stringify({
          listingId: Number(values.listingId),
          requestedDate: values.requestedDate,
          location: values.location.trim(),
          details: values.details.trim()
        })
      });
      dialog.close();
      showToast(result.message);
    }
  } catch (error) {
    console.error(`Could not submit ${form.id}.`, error);
    showToast(error.message || "The request could not be completed. Please try again.");
  } finally {
    if (submitButton?.isConnected) {
      submitButton.disabled = false;
      submitButton.innerHTML = originalLabel;
    }
  }
}

function openReport(listing = null) {
  openDialog(`<div class="dialog-shell">${dialogHeader("HELP US KEEP THINGS CLEAR", "Report a concern")}
    <div class="dialog-note">Reports are sent to the moderation team for review.</div><form class="dialog-form" id="reportForm"><input type="hidden" name="listingId" value="${escapeHtml(listing?.id || "general")}" /><input type="hidden" name="listingTitle" value="${escapeHtml(listing?.title || "General concern")}" /><label class="form-field full"><span>What is the concern?</span><select name="reason" required><option value="">Choose one</option><option>Inaccurate information</option><option>Possible scam or impersonation</option><option>Inappropriate content</option><option>Other concern</option></select></label><label class="form-field full"><span>Your email (optional)</span><input name="email" type="email" placeholder="you@example.com" value="${escapeHtml(currentUser?.email || "")}" /></label><button class="button button-dark dialog-submit" type="submit">Submit report</button></form></div>`);
}

document.addEventListener("submit", event => { void handleSubmit(event); });
document.addEventListener("click", async event => {
  const target = event.target.closest("[data-action], [data-category], [data-nav], .main-nav a");
  if (!target) return;
  if (target.matches(".main-nav a") && !target.dataset.nav) {
    setMobileMenuOpen(false);
    return;
  }
  if (target.dataset.nav) {
    event.preventDefault();
    selectCategory(target.dataset.nav);
    setMobileMenuOpen(false);
    $("#properties").scrollIntoView({ behavior: "smooth" });
    return;
  }
  if (target.dataset.category) {
    selectCategory(target.dataset.category);
    setMobileMenuOpen(false);
    $("#properties").scrollIntoView({ behavior: "smooth" });
    return;
  }
  const { action, id } = target.dataset;
  if (action !== "menu") setMobileMenuOpen(false);
  if (action === "account") openAccount();
  if (action === "login") openLogin();
  if (action === "sell") openListingForm("sale");
  if (action === "investments") await openInvestments();
  if (action === "investment-create") openInvestmentForm();
  if (action === "external-investment-create") openInvestmentForm(true);
  if (action === "external-property-create") openExternalPropertyForm();
  if (action === "investment-interest") {
    if (!requireLogin("Log in to register your interest.")) return;
    try {
      const result = await apiRequest(`/investment-opportunities/${encodeURIComponent(id)}/interest`, {
        method: "POST",
        body: JSON.stringify({})
      });
      showToast(result.message);
    } catch (error) {
      console.error("Could not register investment interest.", error);
      showToast(`Could not record your interest. ${error.message}`);
    }
  }
  if (action === "investment-order") {
    openInvestmentOrder(id, target.dataset.minimum, target.dataset.title);
  }
  if (action === "investment-orders") await openInvestmentOrders();
  if (action === "cancel-investment-order") {
    try {
      const result = await apiRequest(`/investment-orders/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      showToast(result.message);
      await openInvestmentOrders();
    } catch (error) {
      console.error("Could not cancel investment order request.", error);
      showToast(`Could not cancel the request. ${error.message}`);
    }
  }
  if (action === "review-investment-order") {
    try {
      const result = await apiRequest(`/admin/investment-orders/${encodeURIComponent(id)}/review`, {
        method: "POST",
        body: JSON.stringify({ status: target.dataset.status })
      });
      await refreshAdmin("orders");
      showToast(result.message);
    } catch (error) {
      console.error("Could not review investment order request.", error);
      showToast(`Could not review the request. ${error.message}`);
    }
  }
  if (action === "investor-alerts") await openInvestorAlerts();
  if (action === "groups") await openGroups();
  if (action === "group-create") openGroupForm();
  if (action === "group-join") {
    try {
      const result = await apiRequest(`/investor-groups/${encodeURIComponent(id)}/join`, { method: "POST" });
      showToast(result.message);
      await openGroup(id);
    } catch (error) {
      console.error("Could not join investor group.", error);
      showToast(`Could not join the group. ${error.message}`);
    }
  }
  if (action === "group-view") await openGroup(id);
  if (action === "proposal-vote") {
    const groupId = dialogContent.querySelector('input[name="groupId"]')?.value;
    try {
      const result = await apiRequest(`/investor-group-proposals/${encodeURIComponent(id)}/vote`, {
        method: "POST",
        body: JSON.stringify({ vote: target.dataset.vote })
      });
      showToast(result.message);
      await openGroup(groupId);
    } catch (error) {
      console.error("Could not record proposal vote.", error);
      showToast(`Could not record your vote. ${error.message}`);
    }
  }
  if (action === "proposal-close") {
    const groupId = dialogContent.querySelector('input[name="groupId"]')?.value;
    try {
      const result = await apiRequest(`/investor-group-proposals/${encodeURIComponent(id)}/close`, { method: "POST" });
      showToast(result.message);
      await openGroup(groupId);
    } catch (error) {
      console.error("Could not close proposal voting.", error);
      showToast(`Could not close voting. ${error.message}`);
    }
  }
  if (action === "cleaning-request") openCleaningRequest(id);
  if (action === "cleaning-requests") await openCleaningRequests();
  if (action === "enquiries") await openEnquiries();
  if (action === "message-status") {
    try {
      const result = await apiRequest(`/messages/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: target.dataset.status })
      });
      showToast(result.message);
      await openEnquiries();
    } catch (error) {
      console.error("Could not update enquiry status.", error);
      showToast(`Could not update the enquiry. ${error.message}`);
    }
  }
  if (action === "cleaning-request-status") {
    try {
      const result = await apiRequest(`/cleaning-requests/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status: target.dataset.status })
      });
      showToast(result.message);
      await openCleaningRequests();
    } catch (error) {
      console.error("Could not update cleaning service request.", error);
      showToast(`Could not update the request. ${error.message}`);
    }
  }
  if (action === "list-cleaning") openListingForm("cleaning");
  if (action === "list-professional") openListingForm("development");
  if (action === "list-mechanic") openListingForm("mechanic");
  if (action === "list-vehicle") openListingForm("vehicle");
  if (action === "close") { detailRequestId++; dialog.close(); }
  if (action === "detail" && !event.target.closest(".save-button")) await openListingDetail(id);
  if (action === "save") {
    event.stopPropagation();
    const listing = listings.find(item => String(item.id) === String(id));
    if (listing?.sample && !listing.backend) {
      const nextSavedListings = savedListings.includes(String(id)) ? savedListings.filter(saved => saved !== String(id)) : [...savedListings, String(id)];
      if (!writeStore(STORAGE.saved, nextSavedListings)) return;
      savedListings = nextSavedListings;
      renderListings();
      showToast(savedListings.includes(String(id)) ? "Saved to your favorites on this device." : "Removed from your saved listings.");
    } else {
      if (!requireLogin("Log in to save listings to your account.")) return;
      target.disabled = true;
      try {
        const result = await apiRequest(`/saved-listings/${encodeURIComponent(id)}`, { method: "POST" });
        savedListings = result.saved
          ? [...new Set([...savedListings, String(id)])]
          : savedListings.filter(saved => String(saved) !== String(id));
        renderListings();
        showToast(result.message);
      } catch (error) {
        console.error("Could not update saved listing.", error);
        showToast(`Could not update your saved listings. ${error.message}`);
      } finally {
        if (target.isConnected) target.disabled = false;
      }
    }
  }
  if (action === "clear-search") { $("#locationSearch").value = ""; $("#propertyType").value = ""; $("#priceMax").value = ""; renderListings(); }
  if (action === "report") openReport();
  if (action === "report-listing") openReport(listings.find(item => item.id === id));
  if (action === "admin") await openAdmin();
  if (action === "admin-tab") await openAdmin(target.dataset.tab);
  if (action === "saved-listings") {
    dialog.close();
    openSavedListings();
  }
  if (action === "logout") {
    clearSession();
    dialog.close();
    showToast("You have been logged out.");
  }
  if (action === "approve") {
    try {
      const result = await apiRequest(`/admin/listings/${encodeURIComponent(id)}/verify`, { method: "POST" });
      await loadListings();
      await refreshAdmin("listings");
      showToast(result.message);
    } catch (error) {
      console.error("Could not verify listing.", error);
      showToast(`Could not verify listing. ${error.message}`);
    }
  }
  if (action === "approve-opportunity") {
    try {
      const result = await apiRequest(`/admin/investment-opportunities/${encodeURIComponent(id)}/verify`, { method: "POST" });
      await refreshAdmin("opportunities");
      showToast(result.message);
    } catch (error) {
      console.error("Could not review investment opportunity.", error);
      showToast(`Could not publish the opportunity. ${error.message}`);
    }
  }
  if (action === "remove-listing") {
    try {
      const result = await apiRequest(`/admin/listings/${encodeURIComponent(id)}/remove`, { method: "POST" });
      await loadListings();
      await refreshAdmin("listings");
      showToast(result.message);
    } catch (error) {
      console.error("Could not remove listing.", error);
      showToast(`Could not remove listing. ${error.message}`);
    }
  }
  if (action === "remove-user") {
    if (!window.confirm("Remove this user account? This cannot be undone.")) return;
    try {
      const result = await apiRequest(`/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" });
      await refreshAdmin("users");
      showToast(result.message);
    } catch (error) {
      console.error("Could not remove user.", error);
      showToast(`Could not remove user. ${error.message}`);
    }
  }
  if (action === "menu") setMobileMenuOpen(!$(".site-header").classList.contains("menu-open"));
});

$("#searchForm").addEventListener("submit", event => { event.preventDefault(); renderListings(); $("#properties").scrollIntoView({ behavior: "smooth" }); });
$("#propertyType").addEventListener("change", renderListings);
$("#priceMax").addEventListener("change", renderListings);
$("#sortListings").addEventListener("change", renderListings);
document.querySelectorAll(".search-tab").forEach(tab => tab.addEventListener("click", () => selectCategory(tab.dataset.category)));
dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
document.addEventListener("keydown", event => {
  if ((event.key === "Enter" || event.key === " ") && event.target.matches(".listing-card")) { event.preventDefault(); openListingDetail(event.target.dataset.id); }
});
$("#year").textContent = new Date().getFullYear();
updateAccountButton();
renderListings();
void (async () => {
  if (authToken) {
    try {
      const result = await apiRequest("/auth/me");
      currentUser = result.user;
      sessionStorage.setItem("propinet-user", JSON.stringify(currentUser));
      updateAccountButton();
      await loadSavedListings();
    } catch (error) {
      console.warn("The saved session is no longer valid.", error);
      clearSession();
    }
  }
  await loadListings();
})();