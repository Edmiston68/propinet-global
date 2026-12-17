(function exposeContactData(root) {
  const normalizeWhatsAppNumber = (value, countryCode = "NG") => {
    const input = String(value || "").trim();
    const hasInternationalPrefix = input.startsWith("+") || input.startsWith("00");
    let digits = input.replace(/\D/g, "");

    if (digits.startsWith("00")) {
      digits = digits.slice(2);
    } else if (!hasInternationalPrefix && String(countryCode).toUpperCase() === "NG" && /^0\d{10}$/.test(digits)) {
      digits = `234${digits.slice(1)}`;
    } else if (!hasInternationalPrefix && (
      String(countryCode).toUpperCase() !== "NG" || !digits.startsWith("234")
    )) {
      return "";
    }

    return /^[1-9]\d{7,14}$/.test(digits) ? digits : "";
  };

  const whatsappUrl = listing => {
    if (!listing || listing.sample) return "";
    const phone = normalizeWhatsAppNumber(listing.contact, listing.countryCode || "NG");
    if (!phone) return "";
    const message = `Hello, I saw your listing on PROPINET GLOBAL: ${listing.title} in ${listing.location}. Is it available?`;
    return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
  };

  const data = Object.freeze({ normalizeWhatsAppNumber, whatsappUrl });
  if (typeof module !== "undefined" && module.exports) module.exports = data;
  if (root) root.PROPINET_CONTACT_DATA = data;
})(typeof globalThis === "undefined" ? this : globalThis);
