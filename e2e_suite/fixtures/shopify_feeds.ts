export interface ShopifyVariantFixture {
  id: number;
  product_id?: number;
  title: string;
  price: string;
  compare_at_price: string | null;
  sku: string | null;
  available: boolean;
  inventory_quantity?: number;
  position?: number;
}

export interface ShopifyProductFixture {
  id: number;
  title: string;
  handle: string;
  vendor?: string;
  product_type?: string;
  variants: ShopifyVariantFixture[];
}

export interface ShopifyProductsResponse {
  products: ShopifyProductFixture[];
}

export function buildShopifyProduct(options: {
  id: number;
  title: string;
  handle?: string;
  sku: string | null;
  variantTitle?: string;
  price: string;
  compare_at_price?: string | null;
  available?: boolean;
  includeInventoryQty?: boolean;
  inventory_quantity?: number;
}): ShopifyProductFixture {
  const handle =
    options.handle ??
    options.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

  const variant: ShopifyVariantFixture = {
    id: options.id * 100 + 1,
    product_id: options.id,
    title: options.variantTitle ?? 'Default Title',
    price: options.price,
    compare_at_price: options.compare_at_price ?? null,
    sku: options.sku,
    available: options.available ?? true,
    position: 1,
  };

  if (options.includeInventoryQty) {
    variant.inventory_quantity = options.inventory_quantity ?? (variant.available ? 42 : 0);
  }

  return {
    id: options.id,
    title: options.title,
    handle,
    vendor: 'Mock Rival Brand',
    product_type: 'D2C',
    variants: [variant],
  };
}

export function buildPromoFeed(params: {
  id?: number;
  sku: string;
  title: string;
  price: string;
  compareAtPrice: string | null;
  available?: boolean;
}): ShopifyProductsResponse {
  return {
    products: [
      buildShopifyProduct({
        id: params.id ?? 1001,
        title: params.title,
        sku: params.sku,
        price: params.price,
        compare_at_price: params.compareAtPrice,
        available: params.available ?? true,
      }),
    ],
  };
}

export function buildLexicalTrapFeed(sku: string, title = 'Lexical Price Test Product'): ShopifyProductsResponse {
  // "98.00" > "135.00" lexicographically, but 98.0 < 135.0 numerically -> ~27.41% discount
  return {
    products: [
      buildShopifyProduct({
        id: 2001,
        title,
        sku,
        price: '98.00',
        compare_at_price: '135.00',
        available: true,
      }),
    ],
  };
}

export function buildStockoutWithoutInventoryQtyFeed(sku: string, title: string, price = '45.00'): ShopifyProductsResponse {
  // Explicitly omits inventory_quantity so parser must rely on available === false
  return {
    products: [
      buildShopifyProduct({
        id: 3001,
        title,
        sku,
        price,
        compare_at_price: null,
        available: false,
        includeInventoryQty: false,
      }),
    ],
  };
}

export function buildNullAndEmptyCompareAtFeed(skuA: string, skuB: string): ShopifyProductsResponse {
  return {
    products: [
      buildShopifyProduct({
        id: 4001,
        title: 'Null CompareAt Product',
        sku: skuA,
        price: '42.00',
        compare_at_price: null,
        available: true,
      }),
      buildShopifyProduct({
        id: 4002,
        title: 'Empty CompareAt Product',
        sku: skuB,
        price: '48.00',
        compare_at_price: '',
        available: true,
      }),
    ],
  };
}

export function buildPaginatedFeed(params: {
  page1Count?: number;
  targetSku: string;
  targetTitle: string;
  targetPrice: string;
  targetCompareAt?: string | null;
  targetBlankSku?: boolean;
}): {
  page1: ShopifyProductsResponse;
  page2: ShopifyProductsResponse;
  page3: ShopifyProductsResponse;
} {
  const count = params.page1Count ?? 250;
  const page1Products: ShopifyProductFixture[] = [];
  for (let i = 1; i <= count; i++) {
    page1Products.push(
      buildShopifyProduct({
        id: 50000 + i,
        title: `Filler Catalog Item ${i}`,
        sku: `FILLER-${String(i).padStart(4, '0')}`,
        price: '29.99',
        compare_at_price: null,
        available: true,
      })
    );
  }

  const page2Products: ShopifyProductFixture[] = [
    buildShopifyProduct({
      id: 60001,
      title: params.targetTitle,
      sku: params.targetBlankSku ? '' : params.targetSku,
      price: params.targetPrice,
      compare_at_price: params.targetCompareAt ?? null,
      available: true,
    }),
    buildShopifyProduct({
      id: 60002,
      title: 'Secondary Page 2 Item',
      sku: 'FILLER-P2-002',
      price: '19.99',
      available: true,
    }),
  ];

  return {
    page1: { products: page1Products },
    page2: { products: page2Products },
    page3: { products: [] },
  };
}

export function buildCaseWhitespaceAndBlankSkuFeed(params: {
  caseSku: string;
  caseTitle: string;
  casePrice: string;
  blankSkuTitle: string;
  blankSkuPrice: string;
}): ShopifyProductsResponse {
  return {
    products: [
      buildShopifyProduct({
        id: 7001,
        title: params.caseTitle,
        sku: `  ${params.caseSku.toLowerCase()}  `,
        price: params.casePrice,
        compare_at_price: null,
        available: true,
      }),
      buildShopifyProduct({
        id: 7002,
        title: params.blankSkuTitle,
        sku: '',
        price: params.blankSkuPrice,
        compare_at_price: null,
        available: true,
      }),
    ],
  };
}
