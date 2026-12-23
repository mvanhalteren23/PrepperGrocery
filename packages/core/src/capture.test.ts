import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { categoryFromTags, cleanReceiptItems, hasValidCheckDigit, isStoreCode, looksLikePayment, matchNames, nameSimilarity, normalizeBarcode, parsePackageSize, productFromOpenFoodFacts } from "./index";

const check = (body: string) => [..."0123456789"].find((d) => hasValidCheckDigit(body + d))!;

describe("barcodes (SPEC 3.2)", () => {
  it("published examples", () => {
    expect(normalizeBarcode("036000291452", "upc_a")).toBe("0036000291452");
    expect(normalizeBarcode("4006381333931", "ean13")).toBe("4006381333931");
    expect(normalizeBarcode("73513537", "ean8")).toBe("73513537");
    expect(normalizeBarcode("0036000291452", "ean13")).toBe(normalizeBarcode("036000291452", "upc_a")); // same product, two scanners
  });
  it("expands UPC-E in every form scanners report", () => {
    // 042100005264 is written 04252614 (GS1 example)
    for (const c of ["04252614", "0425261", "425261"]) expect(normalizeBarcode(c, "upc_e"), c).toBe("0042100005264");
    expect(normalizeBarcode("04252615", "upc_e")).toBeNull();
    // One per compression rule: last digit 0-2, 3, 4, 5-9.
    const rules: [string, string][] = [["123450", "01200000345"], ["123453", "01230000045"], ["123454", "01234000005"], ["123459", "01234500009"]];
    for (const [e, a] of rules) expect(normalizeBarcode(e, "upc_e"), e).toBe(`0${a}${check(a)}`);
  });
  it("rejects misreads", () => {
    for (const c of ["036000291453", "4006381333932", "abc", "", "12345"]) expect(normalizeBarcode(c), c).toBeNull();
    fc.assert(
      fc.property(fc.stringMatching(/^\d{12}$/), fc.integer({ min: 0, max: 12 }), fc.integer({ min: 1, max: 9 }), (body, at, add) => {
        const good = body + check(body);
        expect(normalizeBarcode(good, "ean13")).toBe(good);
        const bad = [...good];
        bad[at] = String((Number(bad[at]) + add) % 10);
        expect(normalizeBarcode(bad.join(""), "ean13")).toBeNull(); // any single wrong digit is caught
      }),
    );
  });
  it("knows a store's own price and weight labels", () => {
    expect(isStoreCode(normalizeBarcode(`20123400599${check("20123400599")}`, "upc_a")!)).toBe(true);
    expect(isStoreCode("4006381333931")).toBe(false);
    expect(isStoreCode("0036000291452")).toBe(false);
  });
});

describe("product details", () => {
  it("reads package sizes", () => {
    const t = (s: string) => {
      const r = parsePackageSize(s);
      return r && `${r.size}${r.unit}`;
    };
    expect(["540 mL", "6 x 355 ml", "1,5 L", "15 oz (425 g)", "2 kg", "12 fl oz", "1 lb", "33 cl", "12 eggs", ""].map(t)).toEqual(["540ml", "2130ml", "1500ml", "425g", "2000g", "354.8ml", "453.6g", "330ml", null, null]);
  });
  it("maps an Open Food Facts record", () => {
    const p = { product_name: "Haricots noirs", product_name_en: "Black  beans", brands: "Unico, Sofina", quantity: "540 ml", categories_tags: ["en:plant-based-foods", "en:canned-foods", "en:legumes"], nutriments: { "energy-kcal_100g": 90 } };
    expect(productFromOpenFoodFacts("0036000291452", p)).toEqual({ barcode: "0036000291452", name: "Black beans", brand: "Unico", category: "canned", package_size: 540, package_unit: "ml", kcal_per_package: 486 });
    expect(productFromOpenFoodFacts("0036000291452", { ...p, product_quantity: "1.5", product_quantity_unit: "kg" })).toMatchObject({ package_size: 1500, package_unit: "g", kcal_per_package: 1350 });
  });
  it("leaves out what it can't trust", () => {
    expect(productFromOpenFoodFacts("1", { product_name: "  " })).toBeNull();
    expect(productFromOpenFoodFacts("1", { product_name: "X", quantity: "500 g", nutriments: { "energy-kcal_100g": 2000 } })).toMatchObject({ kcal_per_package: null });
    expect(productFromOpenFoodFacts("1", { product_name: "X", nutriments: { "energy-kcal_100g": 200 } })).toMatchObject({ kcal_per_package: null, package_size: null, category: "other" });
  });
  it("categories follow how something is stored", () => {
    const c = (...t: string[]) => categoryFromTags(t.map((x) => `en:${x}`));
    expect([c("fruits", "canned-fruits"), c("beverages", "waters", "spring-waters"), c("dairies", "milks"), c("beverages", "plant-based-milk-alternatives"), c("meats"), c("snacks"), c("beverages", "sodas"), c("fresh-vegetables"), c("pet-food"), categoryFromTags(null)]).toEqual([
      "canned", "water", "dairy", "beverage", "protein", "dry_goods", "beverage", "produce", "other", "other",
    ]);
  });
});

describe("receipts (SPEC 3.2, 6)", () => {
  const line = (raw_text: string, name: string, extra = {}) => ({ raw_text, name, brand: null, category: "canned", quantity: 1, package_size: null, package_unit: null, confidence: 0.9, ...extra });
  it("drops card and payment data", () => {
    for (const s of ["VISA ************1234", "4111 1111 1111 1111", "INTERAC DEBIT 0012", "AUTH# 829103", "XXXXXXXXXXXX9921", "MASTERCARD ****4242", "4111-1111-1111-1111"]) expect(looksLikePayment(s), s).toBe(true);
    for (const s of ["BIRTHDAY CARD", "ORG BNS BLK 15OZ", "DEBIT", "PINE NUTS 200G", "CHIPS KETTLE 220G", "06038318640 BANANAS", "006038318640 BANANAS", "0060383186405 MILK 4L", "006038318640 CHIP COOKIES", "006038318640 GREETING CARD"]) expect(looksLikePayment(s), s).toBe(false);
    const items = cleanReceiptItems({ items: [line("ORG BNS BLK 15OZ", "Organic black beans"), line("VISA ****1234", "Visa"), line("x", "Card 4111 1111 1111 1111"), line("SUBTOTAL 45.10", "Subtotal"), line("GST", "GST"), line("BOTTLE DEPOSIT", "Bottle deposit")] });
    expect(items.map((i) => i.name)).toEqual(["Organic black beans", "Bottle deposit"]);
  });
  it("no long number survives, whatever the model returns", () => {
    fc.assert(
      fc.property(fc.array(fc.record({ raw_text: fc.string({ maxLength: 40, unit: fc.constantFrom(..."0123456789 -*VISA".split("")) }), name: fc.constantFrom("Beans", "Milk") }), { maxLength: 8 }), (xs) => {
        for (const i of cleanReceiptItems({ items: xs.map((x) => line(x.raw_text, x.name)) })) expect(/(?:\d[ -]?){7,}/.test(i.raw_text)).toBe(false);
      }),
    );
  });
  it("keeps groceries whose lines start with a product code, without the code", () => {
    expect(cleanReceiptItems({ items: [line("006038318640 BANANAS", "Bananas"), line("0060383186405 MILK 4L", "Milk")] }).map((i) => i.raw_text)).toEqual(["BANANAS", "MILK 4L"]);
  });
  it("adds repeated lines together and survives bad output", () => {
    expect(cleanReceiptItems({ items: [line("a", "Milk"), line("b", "milk", { quantity: 2, confidence: 0.5 }), line("c", "Milk", { package_size: 4000 }), { junk: true }, null, line("d", "Eggs", { quantity: -1 })] })).toMatchObject([{ name: "Milk", quantity: 3, confidence: 0.5 }, { name: "Milk", package_size: 4000, quantity: 1 }]);
    for (const bad of [null, undefined, 5, {}, { items: "x" }]) expect(cleanReceiptItems(bad)).toEqual([]);
  });
  it("matches names past filler words, sizes and plurals", () => {
    for (const [a, b] of [["Organic black beans", "black bean"], ["Bananas", "Banana"], ["Drinking water", "Drinking water (4 L jug)"], ["Tomatoes", "tomato"], ["Berries", "berry"]] as const) expect(nameSimilarity(a, b), `${a} / ${b}`).toBe(1);
    expect(nameSimilarity("Milk", "Bread")).toBe(0);
  });
  it("close but different products are only suggested, and no row is used twice", () => {
    const rows = [{ id: "m", name: "Milk" }, { id: "b", name: "Black beans" }, { id: "p", name: "Peanut butter" }];
    const r = matchNames([{ name: "Almond milk" }, { name: "Organic black beans" }, { name: "Black beans" }, { name: "Butter" }, { name: "Soap" }], rows);
    expect(r).toEqual([{ id: "m", name: "Milk", sure: false }, { id: "b", name: "Black beans", sure: true }, null, { id: "p", name: "Peanut butter", sure: false }, null]);
    expect(matchNames([{ name: "Almond milk" }, { name: "Milk" }], rows).map((x) => x?.sure)).toEqual([undefined, true]);
  });
});
