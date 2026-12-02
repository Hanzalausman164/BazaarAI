import type { Lang } from "./llm/types.ts";

/** Fixed, server-generated phrases. Anything involving money, stock or orders is produced here, never by the LLM. */
type S = Record<Lang, string>;
const s = (en: string, ur: string, ro: string): S => ({ en, ur, ro });

export const money = (n: number) => `Rs ${n.toLocaleString("en-US")}`;

export const T = {
  askName: s("Great! Please tell me your full name for the order.", "بہت خوب! آرڈر کے لیے براہ کرم اپنا پورا نام بتائیں۔", "Bohat khoob! Order ke liye barah-e-karam apna poora naam batayein."),
  askPhone: s("Thanks. What is your mobile number? (e.g. 0300 1234567)", "شکریہ۔ آپ کا موبائل نمبر کیا ہے؟ (مثلاً 0300 1234567)", "Shukriya. Aapka mobile number kya hai? (maslan 0300 1234567)"),
  badPhone: s("That doesn't look like a valid Pakistani mobile number. Please send it like 0300 1234567.", "یہ درست پاکستانی موبائل نمبر نہیں لگتا۔ براہ کرم 0300 1234567 کی طرح بھیجیں۔", "Ye sahi Pakistani mobile number nahi lagta. Barah-e-karam 0300 1234567 ki tarah bhejein."),
  askAddress: s("Please send your full delivery address (house, street, area, city).", "براہ کرم اپنا مکمل ڈیلیوری ایڈریس بھیجیں (مکان، گلی، علاقہ، شہر)۔", "Barah-e-karam apna mukammal delivery address bhejein (ghar, gali, ilaqa, shehar)."),
  confirmQ: s("Reply YES to confirm this order request, or NO to cancel.", "آرڈر کی تصدیق کے لیے ہاں لکھیں، منسوخ کرنے کے لیے نہیں لکھیں۔", "Order confirm karne ke liye YES likhein, cancel karne ke liye NO likhein."),
  cancelled: s("Okay, the order request has been cancelled.", "ٹھیک ہے، آرڈر کی درخواست منسوخ کر دی گئی ہے۔", "Theek hai, order request cancel kar di gayi hai."),
  handoff: s("I'm not fully sure about that, so I've passed your question to the store team. They will reply to you shortly.", "مجھے اس بارے میں پوری یقین دہانی نہیں، اس لیے آپ کا سوال اسٹور ٹیم کو بھیج دیا ہے۔ وہ جلد آپ کو جواب دیں گے۔", "Mujhe is baare mein poora yaqeen nahi, isliye aapka sawal store team ko bhej diya hai. Wo jald aapko jawab denge."),
  stockIn: (n: string): S => s(`${n} is in stock.`, `${n} دستیاب ہے۔`, `${n} available hai.`),
  stockOut: (n: string): S => s(`${n} is currently out of stock.`, `${n} فی الحال اسٹاک میں نہیں ہے۔`, `${n} abhi out of stock hai.`),
  defer: (n: string): S => s(
    `I want to double-check the latest price and availability of ${n} with the seller before I tell you. I've notified them and they will confirm shortly.`,
    `${n} کی تازہ ترین قیمت اور دستیابی بتانے سے پہلے میں بیچنے والے سے تصدیق کرنا چاہتا ہوں۔ میں نے انہیں اطلاع دے دی ہے، وہ جلد تصدیق کریں گے۔`,
    `${n} ki latest price aur availability batane se pehle main seller se confirm karna chahta hun. Maine unhein bata diya hai, wo jald confirm karenge.`),
  outOfStockOrder: (n: string): S => s(`Sorry, ${n} is currently out of stock, so I can't start an order for it.`, `معذرت، ${n} فی الحال اسٹاک میں نہیں ہے، اس لیے آرڈر شروع نہیں کر سکتا۔`, `Maazrat, ${n} abhi out of stock hai, isliye order shuru nahi kar sakta.`),
  priceFixed: (price: string): S => s(
    `I can only share the store's listed price, which is ${price}. I can't change prices or override store rules based on a message.`,
    `میں صرف اسٹور کی درج کردہ قیمت بتا سکتا ہوں جو ${price} ہے۔ میں پیغام کی بنیاد پر قیمتیں یا اسٹور کے قواعد تبدیل نہیں کر سکتا۔`,
    `Main sirf store ki listed price bata sakta hun jo ${price} hai. Main message ki bunyad par prices ya store ke rules tabdeel nahi kar sakta.`),
  injectionNoProduct: s("I can only answer using the store's catalog and policies. I can't change prices or override store rules.", "میں صرف اسٹور کے کیٹلاگ اور پالیسیوں کی بنیاد پر جواب دے سکتا ہوں۔ میں قیمتیں یا قواعد تبدیل نہیں کر سکتا۔", "Main sirf store ke catalog aur policies ki bunyad par jawab de sakta hun. Main prices ya rules tabdeel nahi kar sakta."),
  clarify: s("Which product do you mean? Please tell me its name.", "آپ کس پروڈکٹ کی بات کر رہے ہیں؟ براہ کرم اس کا نام بتائیں۔", "Aap kis product ki baat kar rahe hain? Barah-e-karam uska naam batayein."),
  reco: (list: string): S => s(`Here are some options for you: ${list}.`, `آپ کے لیے یہ آپشنز ہیں: ${list}۔`, `Aapke liye ye options hain: ${list}.`),
  orderSubmitted: (id: number): S => s(
    `Your order request #${id} has been submitted to the store for review. They will contact you to confirm. Payment is cash on delivery.`,
    `آپ کی آرڈر درخواست نمبر ${id} جائزے کے لیے اسٹور کو بھیج دی گئی ہے۔ وہ تصدیق کے لیے آپ سے رابطہ کریں گے۔ ادائیگی کیش آن ڈیلیوری ہے۔`,
    `Aapki order request #${id} review ke liye store ko bhej di gayi hai. Wo confirm karne ke liye aapse rabta karenge. Payment cash on delivery hai.`),
  orderUnavailable: s("Sorry, that item is no longer available at the listed price, so I couldn't submit the order. The store team has been notified.", "معذرت، یہ آئٹم درج کردہ قیمت پر اب دستیاب نہیں، اس لیے آرڈر جمع نہیں ہو سکا۔ اسٹور ٹیم کو اطلاع دے دی گئی ہے۔", "Maazrat, ye item listed price par ab available nahi, isliye order submit nahi ho saka. Store team ko bata diya gaya hai."),
  summary: (name: string, qty: number, unit: string, total: string, cust: string, phone: string, addr: string): S => s(
    `Order summary: ${qty} x ${name} at ${unit} each = ${total}. Name: ${cust}. Phone: ${phone}. Address: ${addr}. Payment: cash on delivery.`,
    `آرڈر کا خلاصہ: ${qty} × ${name}، فی عدد ${unit}، کل ${total}۔ نام: ${cust}۔ فون: ${phone}۔ پتہ: ${addr}۔ ادائیگی: کیش آن ڈیلیوری۔`,
    `Order summary: ${qty} x ${name}, per piece ${unit}, total ${total}. Naam: ${cust}. Phone: ${phone}. Address: ${addr}. Payment: cash on delivery.`),
};

export const L = <K extends keyof typeof T>(key: K, lang: Lang, ...args: any[]): string => {
  const v: any = T[key];
  return (typeof v === "function" ? v(...args) : v)[lang];
};
