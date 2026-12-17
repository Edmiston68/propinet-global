(function exposeCurrencyData(root) {
  const countries = {
    NG: { name: "Nigeria", currency: "NGN" },
    US: { name: "United States", currency: "USD" },
    GB: { name: "United Kingdom", currency: "GBP" },
    AD: { name: "Andorra", currency: "EUR" },
    MC: { name: "Monaco", currency: "EUR" },
    ME: { name: "Montenegro", currency: "EUR" },
    SM: { name: "San Marino", currency: "EUR" },
    VA: { name: "Vatican City", currency: "EUR" },
    XK: { name: "Kosovo", currency: "EUR" },
    GI: { name: "Gibraltar", currency: "GBP" },
    GG: { name: "Guernsey", currency: "GBP" },
    IM: { name: "Isle of Man", currency: "GBP" },
    JE: { name: "Jersey", currency: "GBP" },
    CA: { name: "Canada", currency: "CAD" },
    AU: { name: "Australia", currency: "AUD" },
    NZ: { name: "New Zealand", currency: "NZD" },
    CH: { name: "Switzerland", currency: "CHF" },
    SE: { name: "Sweden", currency: "SEK" },
    NO: { name: "Norway", currency: "NOK" },
    DK: { name: "Denmark", currency: "DKK" },
    IS: { name: "Iceland", currency: "ISK" },
    HR: { name: "Croatia", currency: "EUR" },
    AL: { name: "Albania", currency: "ALL" },
    BA: { name: "Bosnia and Herzegovina", currency: "BAM" },
    BY: { name: "Belarus", currency: "BYN" },
    LI: { name: "Liechtenstein", currency: "CHF" },
    MD: { name: "Moldova", currency: "MDL" },
    MK: { name: "North Macedonia", currency: "MKD" },
    RS: { name: "Serbia", currency: "RSD" },
    RU: { name: "Russia", currency: "RUB" },
    UA: { name: "Ukraine", currency: "UAH" },
    PL: { name: "Poland", currency: "PLN" },
    CZ: { name: "Czechia", currency: "CZK" },
    HU: { name: "Hungary", currency: "HUF" },
    RO: { name: "Romania", currency: "RON" },
    BG: { name: "Bulgaria", currency: "BGN" },
    GE: { name: "Georgia", currency: "GEL" },
    AM: { name: "Armenia", currency: "AMD" },
    AZ: { name: "Azerbaijan", currency: "AZN" },
    KZ: { name: "Kazakhstan", currency: "KZT" },
    KG: { name: "Kyrgyzstan", currency: "KGS" },
    TJ: { name: "Tajikistan", currency: "TJS" },
    TM: { name: "Turkmenistan", currency: "TMT" },
    UZ: { name: "Uzbekistan", currency: "UZS" },
    JP: { name: "Japan", currency: "JPY" },
    CN: { name: "China", currency: "CNY" },
    IN: { name: "India", currency: "INR" },
    PK: { name: "Pakistan", currency: "PKR" },
    BD: { name: "Bangladesh", currency: "BDT" },
    LK: { name: "Sri Lanka", currency: "LKR" },
    NP: { name: "Nepal", currency: "NPR" },
    SG: { name: "Singapore", currency: "SGD" },
    MY: { name: "Malaysia", currency: "MYR" },
    TH: { name: "Thailand", currency: "THB" },
    ID: { name: "Indonesia", currency: "IDR" },
    PH: { name: "Philippines", currency: "PHP" },
    VN: { name: "Vietnam", currency: "VND" },
    KR: { name: "South Korea", currency: "KRW" },
    HK: { name: "Hong Kong", currency: "HKD" },
    MO: { name: "Macao", currency: "MOP" },
    TW: { name: "Taiwan", currency: "TWD" },
    BN: { name: "Brunei", currency: "BND" },
    KH: { name: "Cambodia", currency: "KHR" },
    LA: { name: "Laos", currency: "LAK" },
    MM: { name: "Myanmar", currency: "MMK" },
    MN: { name: "Mongolia", currency: "MNT" },
    AF: { name: "Afghanistan", currency: "AFN" },
    BT: { name: "Bhutan", currency: "BTN" },
    IQ: { name: "Iraq", currency: "IQD" },
    IR: { name: "Iran", currency: "IRR" },
    LB: { name: "Lebanon", currency: "LBP" },
    PS: { name: "Palestine", currency: "ILS" },
    SY: { name: "Syria", currency: "SYP" },
    YE: { name: "Yemen", currency: "YER" },
    AE: { name: "United Arab Emirates", currency: "AED" },
    SA: { name: "Saudi Arabia", currency: "SAR" },
    QA: { name: "Qatar", currency: "QAR" },
    KW: { name: "Kuwait", currency: "KWD" },
    BH: { name: "Bahrain", currency: "BHD" },
    OM: { name: "Oman", currency: "OMR" },
    JO: { name: "Jordan", currency: "JOD" },
    IL: { name: "Israel", currency: "ILS" },
    TR: { name: "Turkey", currency: "TRY" },
    GH: { name: "Ghana", currency: "GHS" },
    AO: { name: "Angola", currency: "AOA" },
    DZ: { name: "Algeria", currency: "DZD" },
    BW: { name: "Botswana", currency: "BWP" },
    BI: { name: "Burundi", currency: "BIF" },
    CM: { name: "Cameroon", currency: "XAF" },
    CF: { name: "Central African Republic", currency: "XAF" },
    TD: { name: "Chad", currency: "XAF" },
    CG: { name: "Republic of the Congo", currency: "XAF" },
    CD: { name: "Democratic Republic of the Congo", currency: "CDF" },
    CI: { name: "Cote d'Ivoire", currency: "XOF" },
    BJ: { name: "Benin", currency: "XOF" },
    BF: { name: "Burkina Faso", currency: "XOF" },
    ML: { name: "Mali", currency: "XOF" },
    NE: { name: "Niger", currency: "XOF" },
    SN: { name: "Senegal", currency: "XOF" },
    TG: { name: "Togo", currency: "XOF" },
    GQ: { name: "Equatorial Guinea", currency: "XAF" },
    GA: { name: "Gabon", currency: "XAF" },
    GM: { name: "The Gambia", currency: "GMD" },
    GN: { name: "Guinea", currency: "GNF" },
    LR: { name: "Liberia", currency: "LRD" },
    MR: { name: "Mauritania", currency: "MRU" },
    MZ: { name: "Mozambique", currency: "MZN" },
    MW: { name: "Malawi", currency: "MWK" },
    LS: { name: "Lesotho", currency: "LSL" },
    SZ: { name: "Eswatini", currency: "SZL" },
    MG: { name: "Madagascar", currency: "MGA" },
    MU: { name: "Mauritius", currency: "MUR" },
    NA: { name: "Namibia", currency: "NAD" },
    SC: { name: "Seychelles", currency: "SCR" },
    SL: { name: "Sierra Leone", currency: "SLE" },
    SO: { name: "Somalia", currency: "SOS" },
    SS: { name: "South Sudan", currency: "SSP" },
    SD: { name: "Sudan", currency: "SDG" },
    ZM: { name: "Zambia", currency: "ZMW" },
    ZW: { name: "Zimbabwe", currency: "ZWG" },
    CV: { name: "Cabo Verde", currency: "CVE" },
    DJ: { name: "Djibouti", currency: "DJF" },
    ER: { name: "Eritrea", currency: "ERN" },
    ST: { name: "Sao Tome and Principe", currency: "STN" },
    KE: { name: "Kenya", currency: "KES" },
    TZ: { name: "Tanzania", currency: "TZS" },
    UG: { name: "Uganda", currency: "UGX" },
    RW: { name: "Rwanda", currency: "RWF" },
    ET: { name: "Ethiopia", currency: "ETB" },
    EG: { name: "Egypt", currency: "EGP" },
    MA: { name: "Morocco", currency: "MAD" },
    ZA: { name: "South Africa", currency: "ZAR" },
    MX: { name: "Mexico", currency: "MXN" },
    BR: { name: "Brazil", currency: "BRL" },
    AR: { name: "Argentina", currency: "ARS" },
    CL: { name: "Chile", currency: "CLP" },
    CO: { name: "Colombia", currency: "COP" },
    PE: { name: "Peru", currency: "PEN" },
    BS: { name: "The Bahamas", currency: "BSD" },
    BB: { name: "Barbados", currency: "BBD" },
    BZ: { name: "Belize", currency: "BZD" },
    CR: { name: "Costa Rica", currency: "CRC" },
    DO: { name: "Dominican Republic", currency: "DOP" },
    GT: { name: "Guatemala", currency: "GTQ" },
    HT: { name: "Haiti", currency: "HTG" },
    HN: { name: "Honduras", currency: "HNL" },
    JM: { name: "Jamaica", currency: "JMD" },
    NI: { name: "Nicaragua", currency: "NIO" },
    PA: { name: "Panama", currency: "PAB" },
    SV: { name: "El Salvador", currency: "USD" },
    TT: { name: "Trinidad and Tobago", currency: "TTD" },
    BO: { name: "Bolivia", currency: "BOB" },
    EC: { name: "Ecuador", currency: "USD" },
    GY: { name: "Guyana", currency: "GYD" },
    PY: { name: "Paraguay", currency: "PYG" },
    SR: { name: "Suriname", currency: "SRD" },
    UY: { name: "Uruguay", currency: "UYU" },
    VE: { name: "Venezuela", currency: "VES" },
    IE: { name: "Ireland", currency: "EUR" },
    FR: { name: "France", currency: "EUR" },
    DE: { name: "Germany", currency: "EUR" },
    ES: { name: "Spain", currency: "EUR" },
    IT: { name: "Italy", currency: "EUR" },
    NL: { name: "Netherlands", currency: "EUR" },
    BE: { name: "Belgium", currency: "EUR" },
    PT: { name: "Portugal", currency: "EUR" },
    AT: { name: "Austria", currency: "EUR" },
    FI: { name: "Finland", currency: "EUR" },
    GR: { name: "Greece", currency: "EUR" },
    LU: { name: "Luxembourg", currency: "EUR" },
    CY: { name: "Cyprus", currency: "EUR" },
    MT: { name: "Malta", currency: "EUR" },
    EE: { name: "Estonia", currency: "EUR" },
    LV: { name: "Latvia", currency: "EUR" },
    LT: { name: "Lithuania", currency: "EUR" },
    SK: { name: "Slovakia", currency: "EUR" },
    SI: { name: "Slovenia", currency: "EUR" },
    FJ: { name: "Fiji", currency: "FJD" },
    FM: { name: "Micronesia", currency: "USD" },
    KI: { name: "Kiribati", currency: "AUD" },
    MH: { name: "Marshall Islands", currency: "USD" },
    NR: { name: "Nauru", currency: "AUD" },
    PW: { name: "Palau", currency: "USD" },
    PG: { name: "Papua New Guinea", currency: "PGK" },
    SB: { name: "Solomon Islands", currency: "SBD" },
    TO: { name: "Tonga", currency: "TOP" },
    TV: { name: "Tuvalu", currency: "AUD" },
    VU: { name: "Vanuatu", currency: "VUV" },
    WS: { name: "Samoa", currency: "WST" }
  };

  function countryCurrency(countryCode) {
    return countries[String(countryCode || "").trim().toUpperCase()]?.currency || "";
  }

  function convertEstimate(amount, sourceCurrency, targetCurrency, ratesByBase) {
    const value = Number(amount);
    const source = String(sourceCurrency || "").toUpperCase();
    const target = String(targetCurrency || "").toUpperCase();
    if (!Number.isFinite(value) || !source || !target) return null;
    if (source === target) return { amount: value, estimated: false, rate: 1 };
    const rate = Number(ratesByBase?.[source]?.rates?.[target]);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    return { amount: value * rate, estimated: true, rate };
  }

  function isWithinMaxPrice(amount, sourceCurrency, targetCurrency, ratesByBase, maximum) {
    const limit = Number(maximum);
    const value = Number(amount);
    if (!Number.isFinite(limit)) return true;
    if (!Number.isFinite(value) || value <= 0) return false;
    const comparable = convertEstimate(value, sourceCurrency, targetCurrency, ratesByBase);
    return Boolean(comparable && comparable.amount <= limit);
  }

  function isWithinAmountRange(amount, sourceCurrency, targetCurrency, ratesByBase, minimum, maximum) {
    const hasMinimum = minimum !== null && minimum !== undefined;
    const hasMaximum = maximum !== null && maximum !== undefined;
    if (!hasMinimum && !hasMaximum) return true;
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) return false;
    const comparable = convertEstimate(value, sourceCurrency, targetCurrency, ratesByBase);
    if (!comparable) return false;
    return (!hasMinimum || comparable.amount >= Number(minimum))
      && (!hasMaximum || comparable.amount <= Number(maximum));
  }

  const data = Object.freeze({
    countries: Object.freeze(countries),
    countryCurrency,
    convertEstimate,
    isWithinMaxPrice,
    isWithinAmountRange
  });

  if (typeof module !== "undefined" && module.exports) module.exports = data;
  if (root) root.PROPINET_CURRENCY_DATA = data;
})(typeof globalThis === "undefined" ? this : globalThis);