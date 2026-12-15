// Renders the inventory card in jsdom with a mock `hass` and checks stock, history, spend and the forms.
// Run: npm test (in tests/js), after npm install.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const SCRIPT = fs.readFileSync(
  path.join(__dirname, "../../custom_components/turf_manager/frontend/turf-manager.js"),
  "utf8",
);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const plain = (value) => JSON.parse(JSON.stringify(value));
const text = (el) => el.textContent.replace(/\s+/g, " ").trim();

function makeInventory() {
  return {
    products: [
      {
        product_id: "tw", name: "Threeway", product_type: "fertiliser", unit: "L", stock: 2.6,
        low: false, count_needed: false, applications_left: 6, low_stock: 0.5, pack_size: 2,
        last_count: { id: "c1", date: "2026-10-01", amount: 1 },
      },
      {
        product_id: "ba", name: "Bow & <b>Arrow</b>", product_type: "herbicide", unit: "mL", stock: 80,
        low: true, count_needed: false, applications_left: 0, low_stock: 100, pack_size: 500,
        uncounted_applications: ["a7", "a9"],
      },
      {
        product_id: "sh", name: "Sedgehammer", product_type: "herbicide", unit: "g", stock: null,
        low: null, count_needed: false, applications_left: null, low_stock: null, pack_size: null,
        uncounted_applications: [],
      },
      {
        product_id: "fp", name: "Fipronil", product_type: "insecticide", unit: "kg", stock: -0.5,
        low: null, count_needed: true, applications_left: null, low_stock: null, pack_size: 10,
      },
    ],
    records: [
      { id: "c1", type: "count", product_id: "tw", product_name: "Threeway", date: "2026-10-01",
        start: "2026-10-01T10:00:00+10:00", all_day: false, amount: 1, unit: "L" },
      { id: "p1", type: "purchase", product_id: "tw", product_name: "Threeway", date: "2026-10-02",
        start: "2026-10-02T10:00:00+10:00", all_day: false, amount: 2, unit: "L", packs: 1,
        price: 39.95, supplier: "Lawnhub" },
      { id: "p2", type: "purchase", product_id: "ba", product_name: "Bow & Arrow", date: "2026-11-05",
        start: "2026-11-05T00:00:00+10:00", all_day: true, amount: 500, unit: "mL" },
    ],
    spend_season: 39.95,
    currency: "AUD",
  };
}

function mockHass(store) {
  const calls = [];
  const hass = {
    locale: { language: "en-AU" },
    entities: {
      "sensor.threeway_stock": {
        entity_id: "sensor.threeway_stock", device_id: "tw", platform: "turf_manager",
        translation_key: "product_stock",
      },
    },
    states: {
      "sensor.threeway_stock": { state: "2.6", attributes: { last_count: { id: "c1" } } },
    },
    callWS: async (message) => {
      calls.push(message);
      if (message.service === "get_inventory") return { context: {}, response: plain(store.inventory) };
      if (["log_purchase", "set_stock", "delete_inventory_record"].includes(message.service)) {
        return { context: {}, response: { id: "new" } };
      }
      throw new Error(`unexpected ${message.service}`);
    },
  };
  return { hass, calls };
}

async function main() {
  const { window } = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  window.eval(SCRIPT);
  assert.ok(window.customElements.get("turf-manager-inventory-card"));
  assert.ok(window.customCards.some((c) => c.type === "turf-manager-inventory-card"));

  const store = { inventory: makeInventory() };
  const { hass, calls } = mockHass(store);
  const card = window.document.createElement("turf-manager-inventory-card");
  window.document.body.appendChild(card);
  card.setConfig({});
  card.hass = hass;
  await tick();
  const root = card.shadowRoot;

  // Loads the inventory once.
  assert.deepEqual(plain(calls[0]), {
    type: "call_service", domain: "turf_manager", service: "get_inventory",
    service_data: {}, return_response: true,
  });

  // A row per product with its stock and markers.
  const stockRows = () => [...root.querySelectorAll("tr.product")];
  assert.equal(stockRows().length, 4);
  assert.match(text(stockRows()[0]), /Threeway.*2\.6 L/);
  assert.match(text(stockRows()[0]), /6 applications left/);
  assert.match(text(stockRows()[1]), /Bow & <b>Arrow<\/b>/);
  assert.match(text(stockRows()[1]), /80 mL/);
  assert.ok(stockRows()[1].querySelector(".badge"), "low marker");
  assert.match(text(stockRows()[1].querySelector(".badge")), /^Low$/);
  assert.equal(root.querySelector("b"), null, "names are escaped");
  // Sprays that couldn't be subtracted (no rate or lawn area) are pointed out.
  assert.match(text(stockRows()[1]), /2 applications not counted \(no rate or lawn area\)/);
  assert.doesNotMatch(text(stockRows()[0]), /not counted/);
  assert.match(text(stockRows()[2]), /Sedgehammer.*Do a stock count/);
  assert.doesNotMatch(text(stockRows()[2]), /not counted/);
  assert.match(text(stockRows()[3]), /Fipronil.*Count needed/);
  assert.equal(stockRows()[0].querySelector(".badge"), null, "not low");

  // Purchase history, newest first, with price and supplier.
  const purchases = () => [...root.querySelectorAll("tr.purchase")].map(text);
  assert.equal(purchases().length, 2);
  assert.match(purchases()[0], /Bow & Arrow.*500 mL/);
  assert.match(purchases()[1], /Threeway.*2 L.*1 pack.*39\.95.*Lawnhub/);

  // Season spend with the currency.
  assert.match(text(root.querySelector(".spend")), /39\.95/);
  assert.match(text(root.querySelector(".spend")), /\$|AUD/);

  // Product choices in the forms list every product.
  const options = [...root.querySelectorAll('select[name="purchase-product"] option')].map((o) => o.value);
  assert.deepEqual(options, ["tw", "ba", "sh", "fp"]);

  // Purchase by packs, with price and supplier.
  const set = (name, value) => {
    const el = root.querySelector(`[name="${name}"]`);
    el.value = value;
  };
  set("purchase-product", "tw");
  set("purchase-packs", "2");
  set("purchase-price", "79.9");
  set("purchase-supplier", "Lawnhub");
  root.querySelector('button[data-action="purchase"]').click();
  await tick();
  await tick();
  assert.deepEqual(plain(calls.find((c) => c.service === "log_purchase").service_data), {
    product: "tw", packs: 2, price: 79.9, supplier: "Lawnhub",
  });

  // Purchase by amount, nothing else.
  set("purchase-product", "sh");
  set("purchase-amount", "250");
  root.querySelector('button[data-action="purchase"]').click();
  await tick();
  await tick();
  assert.deepEqual(plain(calls.filter((c) => c.service === "log_purchase")[1].service_data), {
    product: "sh", amount: 250,
  });

  // Neither amount nor packs: a message, no call.
  const before = calls.length;
  set("purchase-product", "sh");
  root.querySelector('button[data-action="purchase"]').click();
  await tick();
  assert.equal(calls.length, before);
  assert.match(text(root.querySelector(".error")), /amount or a number of packs/);

  // Stock count.
  set("count-product", "ba");
  set("count-amount", "450");
  root.querySelector('button[data-action="count"]').click();
  await tick();
  await tick();
  assert.deepEqual(plain(calls.find((c) => c.service === "set_stock").service_data), {
    product: "ba", amount: 450,
  });

  // Today's date means "now": it isn't sent, so the record is timed, not
  // stamped at midnight before same-day sprays. Earlier dates are sent.
  const pad = (n) => String(n).padStart(2, "0");
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  set("count-product", "ba");
  set("count-amount", "400");
  set("count-date", todayIso);
  root.querySelector('button[data-action="count"]').click();
  await tick();
  await tick();
  assert.deepEqual(plain(calls.filter((c) => c.service === "set_stock")[1].service_data), {
    product: "ba", amount: 400,
  });
  set("purchase-product", "sh");
  set("purchase-amount", "250");
  set("purchase-date", "2026-01-02");
  root.querySelector('button[data-action="purchase"]').click();
  await tick();
  await tick();
  assert.deepEqual(plain(calls.filter((c) => c.service === "log_purchase")[2].service_data), {
    product: "sh", amount: 250, date: "2026-01-02",
  });
  // Date pickers stop at today.
  for (const name of ["purchase-date", "count-date"]) {
    assert.equal(root.querySelector(`[name="${name}"]`).getAttribute("max"), todayIso);
  }

  // Deleting a purchase asks first.
  root.querySelector('button[data-action="ask-delete"][data-value="p1"]').click();
  assert.equal(calls.filter((c) => c.service === "delete_inventory_record").length, 0);
  root.querySelector('button[data-action="delete"][data-value="p1"]').click();
  await tick();
  await tick();
  assert.deepEqual(plain(calls.find((c) => c.service === "delete_inventory_record").service_data), {
    record_id: "p1",
  });

  // Reloads when a stock sensor changes, not otherwise.
  const loads = () => calls.filter((c) => c.service === "get_inventory").length;
  const loadsBefore = loads();
  card.hass = { ...hass, states: { ...hass.states } };
  await tick();
  assert.equal(loads(), loadsBefore, "no reload without a change");
  card.hass = {
    ...hass,
    states: { ...hass.states, "sensor.threeway_stock": { state: "4.6", attributes: { last_count: { id: "c1" } } } },
  };
  await tick();
  assert.equal(loads(), loadsBefore + 1, "reload on a stock change");

  // Errors from an action are shown.
  card.hass = { ...card._hass, callWS: async () => { throw new Error("Threeway has no pack size"); } };
  set("count-product", "tw");
  set("count-amount", "1");
  root.querySelector('button[data-action="count"]').click();
  await tick();
  assert.match(text(root.querySelector(".error")), /no pack size/);

  // Nothing tracked yet: a pointer to the product settings.
  const empty = window.document.createElement("turf-manager-inventory-card");
  window.document.body.appendChild(empty);
  empty.setConfig({});
  empty.hass = mockHass({ inventory: { products: [], records: [], spend_season: 0, currency: "AUD" } }).hass;
  await tick();
  assert.match(text(empty.shadowRoot.querySelector(".message")), /pack unit/);

  console.log("inventory card: all checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
