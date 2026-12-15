export type LangCode = "km" | "vi" | "en" | "zh";

export type PairId = "km-vi" | "km-en" | "km-zh" | "zh-en";

export interface LanguageMeta {
  code: LangCode;
  name: string;
  nativeName: string;
  bcp47: string;
  scriptNote: string;
}

export interface LanguagePair {
  id: PairId;
  langA: LangCode;
  langB: LangCode;
  label: string;
  nativeLabel: string;
  useCaseHint: string;
}

export interface TranslationDirection {
  pairId: PairId;
  source: LangCode;
  target: LangCode;
}

export const LANGUAGES: Record<LangCode, LanguageMeta> = {
  km: {
    code: "km",
    name: "Khmer",
    nativeName: "ភាសាខ្មែរ",
    bcp47: "km-KH",
    scriptNote: "Khmer script",
  },
  vi: {
    code: "vi",
    name: "Vietnamese",
    nativeName: "Tiếng Việt",
    bcp47: "vi-VN",
    scriptNote: "Quốc ngữ",
  },
  en: {
    code: "en",
    name: "English",
    nativeName: "English",
    bcp47: "en-US",
    scriptNote: "Latin",
  },
  zh: {
    code: "zh",
    name: "Chinese",
    nativeName: "中文",
    bcp47: "zh-CN",
    scriptNote: "Simplified Mandarin",
  },
};

export const LANGUAGE_PAIRS: LanguagePair[] = [
  {
    id: "km-vi",
    langA: "km",
    langB: "vi",
    label: "Khmer ↔ Vietnamese",
    nativeLabel: "ភាសាខ្មែរ ↔ Tiếng Việt",
    useCaseHint: "Cross-border trade, logistics, medical & border affairs",
  },
  {
    id: "km-en",
    langA: "km",
    langB: "en",
    label: "Khmer ↔ English",
    nativeLabel: "ភាសាខ្មែរ ↔ English",
    useCaseHint: "NGO briefings, enterprise meetings & hospitality",
  },
  {
    id: "km-zh",
    langA: "km",
    langB: "zh",
    label: "Khmer ↔ Chinese",
    nativeLabel: "ភាសាខ្មែរ ↔ 中文",
    useCaseHint: "Manufacturing, construction, real estate & investment",
  },
  {
    id: "zh-en",
    langA: "zh",
    langB: "en",
    label: "Chinese ↔ English",
    nativeLabel: "中文 ↔ English",
    useCaseHint: "Regional headquarters, procurement & executive calls",
  },
];

export const SAMPLE_PHRASES: Record<string, { label: string; text: string }[]> = {
  "km->vi": [
    {
      label: "Customs shipment check",
      text: "សួស្តី! ទំនិញរបស់យើងនឹងមកដល់ច្រកព្រំដែនបាវិតនៅម៉ោង ២ រសៀលថ្ងៃនេះ។ សូមជួយរៀបចំឯកសារគយឱ្យរួចរាល់ផង។",
    },
    {
      label: "Supplier pricing inquiry",
      text: "តើយើងអាចបញ្ជាទិញបន្ថែម ៥០០ គ្រឿងសម្រាប់ខែក្រោយបានទេ ហើយតម្លៃដឹកជញ្ជូនដល់ភ្នំពេញប៉ុន្មាន?",
    },
  ],
  "vi->km": [
    {
      label: "Delivery confirmation",
      text: "Xin chào, lô hàng đã thông quan tại cửa khẩu Mộc Bài và dự kiến đến kho Phnom Penh trước 5 giờ chiều nay.",
    },
    {
      label: "Meeting schedule",
      text: "Chúng ta hãy bắt đầu cuộc họp lúc 9 giờ sáng mai để thống nhất kế hoạch giao hàng quý này.",
    },
  ],
  "km->en": [
    {
      label: "Project briefing",
      text: "សូមអរគុណដែលបានចូលរួមកិច្ចប្រជុំថ្ងៃនេះ។ យើងនឹងពិនិត្យមើលវឌ្ឍនភាពគម្រោង និងកាលវិភាគសម្រាប់ខែក្រោយ។",
    },
    {
      label: "Clinic appointment",
      text: "ខ្ញុំចង់ណាត់ជួបវេជ្ជបណ្ឌិតនៅថ្ងៃស្អែកព្រឹក ព្រោះខ្ញុំមានអាការៈឈឺក្បាល និងគ្រុនក្តៅស្រាល។",
    },
  ],
  "en->km": [
    {
      label: "Quality inspection",
      text: "Please check all packaging labels before loading the containers and send us the signed inspection report.",
    },
    {
      label: "Contract renewal",
      text: "We are pleased to extend our partnership agreement for twelve months under the revised delivery schedule.",
    },
  ],
  "km->zh": [
    {
      label: "Factory schedule",
      text: "សូមបញ្ជាក់ថា ខ្សែសង្វាក់ផលិតកម្មទី ២ នឹងបញ្ចប់ការដំឡើងនៅថ្ងៃសុក្រនេះ ហើយអាចចាប់ផ្តើមសាកល្បងនៅថ្ងៃច័ន្ទ។",
    },
    {
      label: "Material order",
      text: "យើងត្រូវការវត្ថុធាតុដើមបន្ថែមឱ្យបានមុនថ្ងៃទី ២០ ខែនេះ ដើម្បីធានាថាការផលិតមិនមានការពន្យារពេល។",
    },
  ],
  "zh->km": [
    {
      label: "QC update",
      text: "这批样品的质量检验已经全部通过，请工厂按照确认的规格安排下周批量生产。",
    },
    {
      label: "Site visit",
      text: "我们明天上午十点抵达西哈努克港园区，请安排翻译和工程负责人一同接待。",
    },
  ],
  "zh->en": [
    {
      label: "Supply chain sync",
      text: "由于港口排期调整，这批货柜的预计到港时间推迟两天，请提前通知下游客户。",
    },
    {
      label: "Technical review",
      text: "请确认最新版本的接口文档是否已经同步给新加坡和金边的开发团队。",
    },
  ],
  "en->zh": [
    {
      label: "Quarterly forecast",
      text: "Based on this quarter's demand across Southeast Asia, we recommend increasing safety stock by fifteen percent.",
    },
    {
      label: "Live call opening",
      text: "Welcome everyone. This session is directly translated in real time—please speak naturally and pause briefly between key points.",
    },
  ],
};

export function isValidDirection(source: LangCode, target: LangCode): boolean {
  if (source === target) return false;
  return LANGUAGE_PAIRS.some(
    (p) =>
      (p.langA === source && p.langB === target) ||
      (p.langB === source && p.langA === target)
  );
}

export function findPairForDirection(
  source: LangCode,
  target: LangCode
): LanguagePair | undefined {
  return LANGUAGE_PAIRS.find(
    (p) =>
      (p.langA === source && p.langB === target) ||
      (p.langB === source && p.langA === target)
  );
}

export function swapDirection(dir: TranslationDirection): TranslationDirection {
  return {
    pairId: dir.pairId,
    source: dir.target,
    target: dir.source,
  };
}

export function selectPair(pairId: PairId): TranslationDirection {
  const pair = LANGUAGE_PAIRS.find((p) => p.id === pairId) ?? LANGUAGE_PAIRS[0];
  return {
    pairId: pair.id,
    source: pair.langA,
    target: pair.langB,
  };
}

export function getDirectionKey(source: LangCode, target: LangCode): string {
  return `${source}->${target}`;
}

export function getDefaultPairForHostLang(hostLang: LangCode): PairId {
  if (hostLang === "vi") return "km-vi";
  if (hostLang === "en") return "km-en";
  if (hostLang === "zh") return "km-zh";
  return "km-vi";
}
