import * as fs from 'fs';
import * as path from 'path';
import { expect, test } from '@playwright/test';
import {
  createIsolatedWorkspace,
  EquilibraApiClient,
  getSim,
  SEEDED_SLUGS,
} from '../helpers/api_client';
import { parseCsv } from '../helpers/csv_parser';

const STATE_DIR = path.resolve(__dirname, '..', '.e2e_state');
const STATE_FILE = path.join(STATE_DIR, 'restart_persistence.json');

interface RestartState {
  workspaceId: number;
  workspaceSlug: string;
  skuId: number;
  skuCode: string;
  calibratedCogs: number;
  approvedPrice: number;
  approvedStrategy: string;
  seedCounts: Record<string, number>;
}

test.describe('Database & Backend Restart Persistence (2-Phase E2E_PHASE=write|verify|all)', () => {
  test('AC-5: Workspace, CSV import, COGS calibration, SKU approval, Playbook & untouched seeds persist across restart', async ({ request }) => {
    const phase = (process.env.E2E_PHASE || 'all').trim().toLowerCase();
    expect(['write', 'verify', 'all'], `Unrecognized E2E_PHASE="${phase}"`).toContain(phase);
    const api = new EquilibraApiClient(request);

    if (phase === 'write' || phase === 'all') {
      const seedCounts: Record<string, number> = {};
      for (const slug of SEEDED_SLUGS) {
        const seedWs = await api.getWorkspace(slug);
        seedCounts[slug] = seedWs.skus.length;
      }

      const ws = await createIsolatedWorkspace(api, {
        tag: 'RESTART-PERSIST',
        skus: [],
      });

      const csvBody = [
        'sku,title,variant_title,price,compare_at_price,cogs,min_margin_floor,monthly_baseline_units',
        'RST-PERS-01,Restart Persisted Whey,2lb Tub,58.00,65.00,19.00,0.38,200',
      ].join('\n');

      const impRes = await api.importSkusCsvRaw(ws.workspace.id, 'restart_catalog.csv', csvBody);
      expect([200, 201]).toContain(impRes.status());

      const afterImport = await api.getWorkspace(ws.workspace.id);
      const sku = afterImport.skus.find((s) => s.sku === 'RST-PERS-01')!;
      expect(sku).toBeDefined();

      const calibratedCogs = 22.5;
      const patched = await api.patchSku(sku.id, { cogs: calibratedCogs });
      const sim = getSim(patched);
      const approved = await api.approveSku(sku.id, {
        status: 'approved',
        approved_price: sim.recommended_price,
        approved_strategy: sim.equilibrium_strategy,
      });

      fs.mkdirSync(STATE_DIR, { recursive: true });
      const state: RestartState = {
        workspaceId: ws.workspace.id,
        workspaceSlug: ws.workspace.slug,
        skuId: sku.id,
        skuCode: sku.sku,
        calibratedCogs,
        approvedPrice: approved.approved_price ?? sim.recommended_price,
        approvedStrategy: approved.approved_strategy ?? sim.equilibrium_strategy,
        seedCounts,
      };
      fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
    }

    if (phase === 'verify' || phase === 'all') {
      expect(fs.existsSync(STATE_FILE), `Missing restart state file at ${STATE_FILE}`).toBe(true);
      const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as RestartState;

      const persisted = await api.getWorkspace(state.workspaceSlug);
      expect(persisted.workspace.id).toBe(state.workspaceId);
      const sku = persisted.skus.find((s) => s.sku === state.skuCode);
      expect(sku).toBeDefined();
      expect(sku!.cogs).toBeCloseTo(state.calibratedCogs, 2);
      expect(sku!.approval_status).toBe('approved');
      expect(sku!.approved_price).toBeCloseTo(state.approvedPrice, 2);
      expect(sku!.approved_strategy).toBe(state.approvedStrategy);

      const { text } = await api.exportPlaybookCsv(state.workspaceId, 'approved');
      const parsed = parseCsv(text);
      expect(parsed.records.length).toBe(1);
      expect(text).toContain(state.skuCode);

      for (const [slug, count] of Object.entries(state.seedCounts)) {
        const seedWs = await api.getWorkspace(slug);
        expect(seedWs.skus.length).toBe(count);
      }

      if (phase === 'all') {
        fs.rmSync(STATE_FILE, { force: true });
      }
    }
  });
});
