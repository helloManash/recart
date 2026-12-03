// Synthetic data only. No real customers, accounts or orders.
// Points accounts imitate the shape of a a payments service points payment method
// (category Points, loyaltyProgram, usable balance), simplified for the demo.

export const PROGRAMS = Object.freeze({
  VPoints: { id: "VPoints", name: { en: "V POINT", ja: "Vポイント" }, idName: "V POINT number", yenPerPoint: 1, color: "#0b3d91" },
  RecruitPoints: { id: "RecruitPoints", name: { en: "Recruit Points", ja: "リクルートポイント" }, idName: "Recruit ID", yenPerPoint: 1, color: "#e60012" },
  DocomoPoints: { id: "DocomoPoints", name: { en: "d POINT", ja: "dポイント" }, idName: "d ACCOUNT", yenPerPoint: 1, color: "#cc0033" },
});

export const CATALOG = Object.freeze([
  { asin: "B0DEMO0001", title: { en: "Stainless Steel Water Bottle 500 ml, Vacuum Insulated", ja: "ステンレス製ウォーターボトル 500ml 真空断熱" }, brand: "Hoshi Home", category: "Home & Kitchen", priceYen: 1380, listYen: 1980, rating: 4.4, reviews: 2381, prime: true, image: "bottle" },
  { asin: "B0DEMO0002", title: { en: "Wireless Earbuds with Charging Case, 30 h Battery", ja: "ワイヤレスイヤホン 充電ケース付き 30時間再生" }, brand: "Sora Audio", category: "Electronics", priceYen: 4980, listYen: 6980, rating: 4.2, reviews: 5120, prime: true, image: "earbuds" },
  { asin: "B0DEMO0003", title: { en: "Kitchen Sponge, Pack of 5", ja: "キッチンスポンジ 5個パック" }, brand: "Kirei", category: "Home & Kitchen", priceYen: 199, rating: 4.5, reviews: 912, prime: true, image: "sponge" },
  { asin: "B0DEMO0004", title: { en: "Japanese Green Tea, 100 Bags", ja: "緑茶 ティーバッグ 100袋" }, brand: "Shizuoka Leaf", category: "Food & Beverage", priceYen: 1248, rating: 4.6, reviews: 3304, prime: true, image: "tea" },
  { asin: "B0DEMO0005", title: { en: "Running Shoes, Lightweight, Breathable Mesh", ja: "軽量ランニングシューズ 通気性メッシュ" }, brand: "Kaze", category: "Fashion", priceYen: 6980, listYen: 8990, rating: 4.1, reviews: 764, prime: false, image: "shoes" },
  { asin: "B0DEMO0006", title: { en: "Paperback Novel: The Long Summer", ja: "文庫本「長い夏」" }, brand: "Aozora Books", category: "Books", priceYen: 880, rating: 4.7, reviews: 1489, prime: true, image: "book" },
  { asin: "B0DEMO0007", title: { en: "Smart Speaker with Clock Display", ja: "時計付きスマートスピーカー" }, brand: "Sora Audio", category: "Electronics", priceYen: 7980, listYen: 9980, rating: 4.5, reviews: 10233, prime: true, image: "speaker" },
  { asin: "B0DEMO0008", title: { en: "Ceramic Coffee Mug 350 ml, Set of 2", ja: "陶器マグカップ 350ml 2個セット" }, brand: "Hoshi Home", category: "Home & Kitchen", priceYen: 1680, rating: 4.3, reviews: 645, prime: true, image: "mug" },
  { asin: "B0DEMO0009", title: { en: "Backpack 20 L, Water Resistant", ja: "リュック 20L 撥水" }, brand: "Kaze", category: "Fashion", priceYen: 3480, listYen: 4280, rating: 4.4, reviews: 2207, prime: true, image: "backpack" },
  { asin: "B0DEMO0010", title: { en: "USB-C Fast Charger 30 W", ja: "USB-C 急速充電器 30W" }, brand: "Denki", category: "Electronics", priceYen: 1990, rating: 4.6, reviews: 8811, prime: true, image: "charger" },
  { asin: "B0DEMO0011", title: { en: "Organic Rice 5 kg", ja: "有機栽培米 5kg" }, brand: "Niigata Farm", category: "Food & Beverage", priceYen: 3280, rating: 4.5, reviews: 1320, prime: false, image: "rice" },
  { asin: "B0DEMO0012", title: { en: "LED Desk Lamp, Dimmable", ja: "LEDデスクライト 調光機能付き" }, brand: "Denki", category: "Home & Kitchen", priceYen: 2780, listYen: 3580, rating: 4.3, reviews: 1876, prime: true, image: "lamp" },
]);

export const SHIPPING_YEN = 460;
export const FREE_SHIPPING_FROM_YEN = 2000;

// Demo customers. Names and numbers are made up.
export const CUSTOMERS = Object.freeze([
  {
    id: "demo-hanako",
    name: "Hanako",
    language: "ja",
    timezone: "Asia/Tokyo",
    phone: "+81-90-0000-0001 (simulated)",
    hasAlexaDevice: true,
    preferredChannel: "voice",
    consent: { marketingContact: true, voiceCalls: true, alexaNotifications: true, sms: true },
    points: [
      { program: "VPoints", balance: 1200, applyByDefault: false, memberTail: "1004" },
      { program: "RecruitPoints", balance: 800, applyByDefault: false, expiresInDays: 10, memberTail: "3317" },
      { program: "DocomoPoints", balance: 500, applyByDefault: false, memberTail: "4821" },
    ],
  },
  {
    id: "demo-taro",
    name: "Taro",
    language: "ja",
    timezone: "Asia/Tokyo",
    phone: "+81-90-0000-0002 (simulated)",
    hasAlexaDevice: true,
    preferredChannel: "alexa",
    consent: { marketingContact: true, voiceCalls: true, alexaNotifications: true, sms: true },
    points: [
      { program: "RecruitPoints", balance: 3500, applyByDefault: false, memberTail: "2290" },
      { program: "DocomoPoints", balance: 640, applyByDefault: false, memberTail: "5512" },
    ],
    eligible: [{ program: "VPoints", balance: 800, memberTail: "7710" }],
  },
  {
    id: "demo-priya",
    name: "Priya",
    language: "en",
    timezone: "Asia/Tokyo",
    phone: "+81-90-0000-0003 (simulated)",
    hasAlexaDevice: false,
    preferredChannel: "voice",
    consent: { marketingContact: true, voiceCalls: true, alexaNotifications: false, sms: true },
    points: [{ program: "DocomoPoints", balance: 5200, applyByDefault: false, memberTail: "6031" }],
    eligible: [{ program: "RecruitPoints", balance: 1500, memberTail: "3058" }],
  },
  {
    id: "demo-kenji",
    name: "Kenji",
    language: "ja",
    timezone: "Asia/Tokyo",
    phone: "+81-90-0000-0004 (simulated)",
    hasAlexaDevice: false,
    preferredChannel: "sms",
    consent: { marketingContact: false, voiceCalls: false, alexaNotifications: false, sms: false },
    points: [{ program: "VPoints", balance: 9000, applyByDefault: false, memberTail: "8846" }],
    eligible: [{ program: "DocomoPoints", balance: 4100, memberTail: "9264" }],
  },
]);

// Synthetic customers created by the batch simulator live here, separate from the named demo customers.
const simulatedCustomers = new Map();

export function registerSimulatedCustomer(customer) {
  simulatedCustomers.set(customer.id, customer);
  return customer;
}

export function clearSimulatedCustomers() {
  simulatedCustomers.clear();
}

// Changes a shopper made on the points accounts page (enroll, un-enroll, default, contact opt-ins), by customer id.
// The static site keeps them in localStorage and loads them here.
const accountChanges = new Map();

export function setAccountChanges(id, changes) {
  accountChanges.set(id, changes);
}

export function allAccountChanges() {
  return Object.fromEntries(accountChanges);
}

export function clearAccountChanges() {
  accountChanges.clear();
}

export function findCustomer(id) {
  const base = CUSTOMERS.find((c) => c.id === id) || simulatedCustomers.get(id);
  const changes = base && accountChanges.get(id);
  return changes ? { ...base, ...changes } : base;
}

export function findProduct(asin) {
  return CATALOG.find((p) => p.asin === asin);
}
