import type { ProfileType, SKUCreate, RivalCreate } from "./types";

export interface OnboardingTemplate {
  brandName: string;
  vertical: string;
  storeUrl: string;
  currency: string;
  skus: SKUCreate[];
  rivals: RivalCreate[];
}

export const VERTICAL_OPTIONS = [
  "Supplements",
  "Coffee",
  "Skincare",
  "Pet Care",
  "Accessories",
  "Apparel",
] as const;

export const CURRENCY_OPTIONS = ["USD", "CAD", "GBP", "EUR", "AUD"] as const;

export const RIVAL_PROFILE_OPTIONS: {
  value: "" | ProfileType;
  label: string;
}[] = [
  { value: "", label: "Auto-Detect (Bayesian)" },
  { value: "aggressive_undercutter", label: "Aggressive Undercutter" },
  { value: "tit_for_tat", label: "Tit-for-Tat" },
  { value: "steady_premium", label: "Steady Premium" },
];

export const QUICK_START_TEMPLATES: Record<string, OnboardingTemplate> = {
  Supplements: {
    brandName: "Veloce Nutrition Lab",
    vertical: "Supplements",
    storeUrl: "https://velocenutrition.myshopify.com",
    currency: "USD",
    skus: [
      {
        sku: "VNL-CREA-300",
        title: "Micronized Creatine Monohydrate",
        variant_title: "300g Unflavored",
        price: 38.0,
        compare_at_price: 44.0,
        cogs: 11.4,
        min_margin_floor: 0.4,
        monthly_baseline_units: 320,
        bundle_name: "Travel Funnel + 14-Day Scoop Pack",
        bundle_cost: 2.2,
        bundle_perceived_value: 9.5,
      },
      {
        sku: "VNL-ELEC-30",
        title: "Zero-Sugar Hydration Electrolytes",
        variant_title: "30 Stick Packs",
        price: 42.0,
        compare_at_price: 48.0,
        cogs: 12.8,
        min_margin_floor: 0.38,
        monthly_baseline_units: 260,
        bundle_name: "Insulated Shaker Bottle",
        bundle_cost: 3.1,
        bundle_perceived_value: 14.0,
      },
      {
        sku: "VNL-WHEY-2LB",
        title: "Grass-Fed Whey Isolate",
        variant_title: "2lb Vanilla Bean",
        price: 64.0,
        compare_at_price: 72.0,
        cogs: 24.5,
        min_margin_floor: 0.35,
        monthly_baseline_units: 210,
        bundle_name: "10-Serving Pre-Workout Sachet Trio",
        bundle_cost: 3.6,
        bundle_perceived_value: 15.0,
      },
    ],
    rivals: [
      {
        name: "IronPeak Labs",
        store_url: "https://ironpeaklabs.myshopify.com",
        profile_type: "aggressive_undercutter",
      },
      {
        name: "PureForm Athletics",
        store_url: "https://pureformathletics.myshopify.com",
        profile_type: "tit_for_tat",
      },
      {
        name: "Kinetix Bio",
        store_url: "https://kinetixbio.myshopify.com",
        profile_type: "steady_premium",
      },
    ],
  },
  Coffee: {
    brandName: "Highland Ember Roasters",
    vertical: "Coffee",
    storeUrl: "https://highlandember.myshopify.com",
    currency: "USD",
    skus: [
      {
        sku: "HER-ESP-12OZ",
        title: "Single-Origin Espresso Roast",
        variant_title: "12oz Whole Bean",
        price: 24.0,
        compare_at_price: 28.0,
        cogs: 8.2,
        min_margin_floor: 0.36,
        monthly_baseline_units: 410,
        bundle_name: "Barista Tasting Guide + 2oz Sample",
        bundle_cost: 1.5,
        bundle_perceived_value: 6.5,
      },
      {
        sku: "HER-COLD-32OZ",
        title: "Velvet Cold Brew Concentrate",
        variant_title: "32oz Glass Carafe",
        price: 29.0,
        compare_at_price: 34.0,
        cogs: 9.9,
        min_margin_floor: 0.35,
        monthly_baseline_units: 290,
        bundle_name: "Reusable Metal Straw Set",
        bundle_cost: 1.8,
        bundle_perceived_value: 8.0,
      },
      {
        sku: "HER-MATCHA-60G",
        title: "Ceremonial Uji Matcha Tin",
        variant_title: "60g First Harvest",
        price: 39.0,
        compare_at_price: 45.0,
        cogs: 13.4,
        min_margin_floor: 0.4,
        monthly_baseline_units: 195,
        bundle_name: "Mini Bamboo Whisk",
        bundle_cost: 2.5,
        bundle_perceived_value: 11.0,
      },
    ],
    rivals: [
      {
        name: "Driftwood Coffee Co",
        store_url: "https://driftwoodcoffee.myshopify.com",
        profile_type: "aggressive_undercutter",
      },
      {
        name: "Copper Kettle Roastery",
        store_url: "https://copperkettle.myshopify.com",
        profile_type: "tit_for_tat",
      },
      {
        name: "Solstice Reserve",
        store_url: "https://solsticereserve.myshopify.com",
        profile_type: "steady_premium",
      },
    ],
  },
  Skincare: {
    brandName: "Verdant Dew Botanicals",
    vertical: "Skincare",
    storeUrl: "https://verdantdew.myshopify.com",
    currency: "USD",
    skus: [
      {
        sku: "VDB-VITC-30ML",
        title: "Ferulic Vitamin C Glow Serum",
        variant_title: "30ml Amber Dropper",
        price: 58.0,
        compare_at_price: 68.0,
        cogs: 14.5,
        min_margin_floor: 0.45,
        monthly_baseline_units: 245,
        bundle_name: "Travel Eye Patch Duo",
        bundle_cost: 2.4,
        bundle_perceived_value: 12.0,
      },
      {
        sku: "VDB-BARR-50ML",
        title: "Ceramide Barrier Repair Cream",
        variant_title: "50ml Airless Jar",
        price: 48.0,
        compare_at_price: 54.0,
        cogs: 12.9,
        min_margin_floor: 0.42,
        monthly_baseline_units: 310,
        bundle_name: "Mini Cleansing Balm 15ml",
        bundle_cost: 2.1,
        bundle_perceived_value: 10.5,
      },
      {
        sku: "VDB-SPF-50ML",
        title: "Invisible Mineral Fluid SPF 50",
        variant_title: "50ml Tube",
        price: 36.0,
        compare_at_price: 42.0,
        cogs: 10.2,
        min_margin_floor: 0.38,
        monthly_baseline_units: 350,
        bundle_name: "Canvas Travel Pouch",
        bundle_cost: 1.9,
        bundle_perceived_value: 9.0,
      },
    ],
    rivals: [
      {
        name: "AuraLab Clinical",
        store_url: "https://auralabclinical.myshopify.com",
        profile_type: "aggressive_undercutter",
      },
      {
        name: "Petal & Peptide",
        store_url: "https://petalpeptide.myshopify.com",
        profile_type: "tit_for_tat",
      },
      {
        name: "Maison Botanique",
        store_url: "https://maisonbotanique.myshopify.com",
        profile_type: "steady_premium",
      },
    ],
  },
};

export function getQuickStartTemplate(vertical: string): OnboardingTemplate {
  if (QUICK_START_TEMPLATES[vertical]) {
    return QUICK_START_TEMPLATES[vertical];
  }
  const base = QUICK_START_TEMPLATES.Supplements;
  return {
    ...base,
    brandName: `Apex ${vertical} Studio`,
    vertical,
  };
}

export const SAMPLE_CSV_SNIPPET = `sku,title,variant_title,price,compare_at_price,cogs,min_margin_floor,monthly_baseline_units,bundle_name,bundle_cost,bundle_perceived_value
DEMO-SKU-01,Daily Magnesium Complex,90 Capsules,42.00,48.00,12.50,0.38,240,Sleep Ritual Guide + 7-Day Pack,2.10,9.50
DEMO-SKU-02,Organic Greens Powder,30 Servings,54.00,62.00,17.80,0.35,190,Frother Wand,2.80,12.00`;

export const SAMPLE_JSON_SNIPPET = `[
  {
    "sku": "DEMO-SKU-01",
    "title": "Daily Magnesium Complex",
    "variant_title": "90 Capsules",
    "price": 42.0,
    "compare_at_price": 48.0,
    "cogs": 12.5,
    "min_margin_floor": 0.38,
    "monthly_baseline_units": 240,
    "bundle_name": "Sleep Ritual Guide + 7-Day Pack",
    "bundle_cost": 2.1,
    "bundle_perceived_value": 9.5
  }
]`;
