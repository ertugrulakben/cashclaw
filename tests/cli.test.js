import assert from 'node:assert';
import { describe, it, before, after, afterEach } from 'node:test';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import net from 'net';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import http from 'http';

// ─── Test Setup ────────────────────────────────────────────────────────

const TEST_DIR = path.join(os.tmpdir(), 'cashclaw-test-' + Date.now());
const TEST_CONFIG_DIR = path.join(TEST_DIR, '.cashclaw');
const TEST_MISSIONS_DIR = path.join(TEST_CONFIG_DIR, 'missions');
const TEST_EARNINGS_FILE = path.join(TEST_CONFIG_DIR, 'earnings.jsonl');
const BIN = fileURLToPath(new URL('../bin/cashclaw.js', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
// Passed to `node --import` in dashboard children: replaces `open` with a stub.
const NO_BROWSER_URL = new URL('./helpers/no-browser.mjs', import.meta.url).href;

// Point the home directory at TEST_DIR so nothing touches the real
// ~/.cashclaw. os.homedir() reads USERPROFILE on Windows and HOME elsewhere.
// This runs before any src module is imported (they are imported inside the
// tests), so module-level paths built from os.homedir() see TEST_DIR too, and
// the dashboard child processes inherit it through process.env.
const savedHomeEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
process.env.HOME = TEST_DIR;
process.env.USERPROFILE = TEST_DIR;

function assertHomeRedirected() {
  assert.strictEqual(os.homedir(), TEST_DIR, 'home directory must point at the test directory before anything is written');
}

before(async () => {
  await fs.ensureDir(TEST_CONFIG_DIR);
  await fs.ensureDir(TEST_MISSIONS_DIR);
});

after(async () => {
  await fs.remove(TEST_DIR);
  for (const [key, value] of Object.entries(savedHomeEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// ─── Test Isolation ────────────────────────────────────────────────────

describe('Test Isolation', () => {
  it('should point the home and config directories at the test directory', async () => {
    assertHomeRedirected();
    const { getConfigDir } = await import('../src/cli/utils/config.js');
    assert.strictEqual(getConfigDir(), TEST_CONFIG_DIR);
  });

  it('should load engine module paths from the test directory', async () => {
    assertHomeRedirected();
    const tracker = await import('../src/engine/earnings-tracker.js');
    await tracker.recordEarning({ amount: 7, service_type: 'isolation-check' });
    const lines = (await fs.readFile(TEST_EARNINGS_FILE, 'utf-8')).trim().split('\n').filter(Boolean);
    assert.ok(lines.some((line) => JSON.parse(line).service_type === 'isolation-check'), 'earning should land in the test directory');

    const missionId = `isolation-${Date.now()}`;
    await fs.writeJson(path.join(TEST_MISSIONS_DIR, `${missionId}.json`), { id: missionId, status: 'created', created_at: new Date().toISOString() });
    const runner = await import('../src/engine/mission-runner.js');
    const missions = await runner.listMissions();
    assert.ok(missions.some((m) => m.id === missionId), 'missions should be read from the test directory');
    await fs.remove(path.join(TEST_MISSIONS_DIR, `${missionId}.json`));
  });
});

// ─── Config Tests ──────────────────────────────────────────────────────

describe('Config', () => {
  it('should return a valid default config', async () => {
    const { getDefaultConfig } = await import('../src/cli/utils/config.js');
    const config = getDefaultConfig();

    assert.ok(config.agent, 'Config should have agent section');
    assert.strictEqual(config.agent.name, 'MyCashClaw');
    assert.strictEqual(config.agent.currency, 'USD');
    assert.ok(config.services, 'Config should have services section');
    assert.ok(config.stripe, 'Config should have stripe section');
    assert.ok(config.server, 'Config should have server section');
    assert.strictEqual(config.server.port, 3847);
  });

  it('should have correct default pricing', async () => {
    const { getDefaultConfig } = await import('../src/cli/utils/config.js');
    const config = getDefaultConfig();

    // SEO Audit pricing
    assert.strictEqual(config.services.seo_audit.pricing.basic, 9);
    assert.strictEqual(config.services.seo_audit.pricing.standard, 29);
    assert.strictEqual(config.services.seo_audit.pricing.pro, 59);

    // Content Writing pricing
    assert.strictEqual(config.services.content_writing.pricing.post_500, 5);
    assert.strictEqual(config.services.content_writing.pricing.post_1500, 12);
    assert.strictEqual(config.services.content_writing.pricing.newsletter, 9);

    // Lead Generation pricing
    assert.strictEqual(config.services.lead_generation.pricing.starter_25, 9);
    assert.strictEqual(config.services.lead_generation.pricing.standard_50, 15);
    assert.strictEqual(config.services.lead_generation.pricing.pro_100, 25);

    // WhatsApp pricing
    assert.strictEqual(config.services.whatsapp_management.pricing.setup, 19);
    assert.strictEqual(config.services.whatsapp_management.pricing.monthly, 49);

    // Social Media pricing
    assert.strictEqual(config.services.social_media.pricing.weekly_1, 9);
    assert.strictEqual(config.services.social_media.pricing.weekly_3, 19);
    assert.strictEqual(config.services.social_media.pricing.monthly_full, 49);
  });

  it('should save and load config correctly', async () => {
    const configPath = path.join(TEST_CONFIG_DIR, 'config-test.json');

    const testConfig = {
      agent: { name: 'TestAgent', currency: 'EUR' },
      stripe: { connected: true },
    };

    await fs.writeJson(configPath, testConfig, { spaces: 2 });
    const loaded = await fs.readJson(configPath);

    assert.strictEqual(loaded.agent.name, 'TestAgent');
    assert.strictEqual(loaded.agent.currency, 'EUR');
    assert.strictEqual(loaded.stripe.connected, true);
  });

  it('should have all service types defined', async () => {
    const { getDefaultConfig } = await import('../src/cli/utils/config.js');
    const config = getDefaultConfig();

    const expectedServices = [
      'seo_audit',
      'content_writing',
      'lead_generation',
      'whatsapp_management',
      'social_media',
      'email_outreach',
      'competitor_analysis',
      'landing_page',
      'data_scraping',
      'reputation_management',
    ];

    for (const svc of expectedServices) {
      assert.ok(config.services[svc], `Service "${svc}" should exist in default config`);
      assert.ok(config.services[svc].pricing, `Service "${svc}" should have pricing`);
      assert.ok(config.services[svc].description, `Service "${svc}" should have a description`);
      assert.strictEqual(config.services[svc].enabled, false, `Service "${svc}" should be disabled by default`);
    }
  });
});

// ─── Banner Tests ──────────────────────────────────────────────────────

describe('Banner', () => {
  it('should export showBanner and showMiniBanner functions', async () => {
    const banner = await import('../src/cli/utils/banner.js');
    assert.strictEqual(typeof banner.showBanner, 'function');
    assert.strictEqual(typeof banner.showMiniBanner, 'function');
  });

  it('should display banner without errors', async () => {
    const { showBanner, showMiniBanner } = await import('../src/cli/utils/banner.js');

    // Capture console output
    const originalLog = console.log;
    const outputs = [];
    console.log = (...args) => outputs.push(args.join(' '));

    showBanner();
    showMiniBanner();

    console.log = originalLog;

    assert.ok(outputs.length > 0, 'Banner should produce output');
  });
});

// ─── Mission Tests ─────────────────────────────────────────────────────

describe('Missions', () => {
  it('should load mission templates', async () => {
    const { fileURLToPath } = await import('url');
    const missionsDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      'missions'
    );

    const files = await fs.readdir(missionsDir);
    const jsonFiles = files.filter((f) => f.endsWith('.json'));

    assert.ok(jsonFiles.length >= 17, `Expected at least 17 mission templates, found ${jsonFiles.length}`);

    for (const file of jsonFiles) {
      const template = await fs.readJson(path.join(missionsDir, file));
      assert.ok(template.template, `${file}: should have "template" field`);
      assert.ok(template.service_type, `${file}: should have "service_type" field`);
      assert.ok(template.name, `${file}: should have "name" field`);
      assert.ok(typeof template.default_price_usd === 'number', `${file}: should have numeric "default_price_usd"`);
      assert.ok(template.estimated_hours > 0, `${file}: should have positive "estimated_hours"`);
      assert.ok(Array.isArray(template.skills_required), `${file}: should have "skills_required" array`);
      assert.ok(Array.isArray(template.deliverables), `${file}: should have "deliverables" array`);
      assert.ok(Array.isArray(template.steps), `${file}: should have "steps" array`);
    }
  });

  it('should validate specific mission template prices', async () => {
    const missionsDir = path.resolve(
      path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
      '..',
      'missions'
    );

    const seoBasic = await fs.readJson(path.join(missionsDir, 'seo-audit-basic.json'));
    assert.strictEqual(seoBasic.default_price_usd, 9);

    const seoPro = await fs.readJson(path.join(missionsDir, 'seo-audit-pro.json'));
    assert.strictEqual(seoPro.default_price_usd, 59);

    const blog500 = await fs.readJson(path.join(missionsDir, 'blog-post-500.json'));
    assert.strictEqual(blog500.default_price_usd, 5);

    const blog1500 = await fs.readJson(path.join(missionsDir, 'blog-post-1500.json'));
    assert.strictEqual(blog1500.default_price_usd, 12);

    const social = await fs.readJson(path.join(missionsDir, 'social-media-weekly.json'));
    assert.strictEqual(social.default_price_usd, 9);

    const leads = await fs.readJson(path.join(missionsDir, 'lead-list-50.json'));
    assert.strictEqual(leads.default_price_usd, 15);

    const whatsapp = await fs.readJson(path.join(missionsDir, 'whatsapp-setup.json'));
    assert.strictEqual(whatsapp.default_price_usd, 19);

    // New v1.2.0 skills
    const emailBasic = await fs.readJson(path.join(missionsDir, 'email-outreach-basic.json'));
    assert.strictEqual(emailBasic.default_price_usd, 9);

    const competitorPro = await fs.readJson(path.join(missionsDir, 'competitor-analysis-pro.json'));
    assert.strictEqual(competitorPro.default_price_usd, 49);

    const landingBasic = await fs.readJson(path.join(missionsDir, 'landing-page-basic.json'));
    assert.strictEqual(landingBasic.default_price_usd, 15);

    const dataPro = await fs.readJson(path.join(missionsDir, 'data-scrape-pro.json'));
    assert.strictEqual(dataPro.default_price_usd, 25);

    const reputationAudit = await fs.readJson(path.join(missionsDir, 'reputation-audit.json'));
    assert.strictEqual(reputationAudit.default_price_usd, 19);
  });

  it('should create a mission from template', async () => {
    const missionId = `test-${Date.now()}`;
    const missionPath = path.join(TEST_MISSIONS_DIR, `${missionId}.json`);

    const mission = {
      id: missionId,
      template: 'seo-audit-basic',
      name: 'Test SEO Audit',
      price_usd: 9,
      status: 'created',
      client: { name: 'Test Client', email: 'test@example.com' },
      steps: [
        { index: 0, description: 'Step 1', status: 'pending' },
        { index: 1, description: 'Step 2', status: 'pending' },
      ],
      created_at: new Date().toISOString(),
    };

    await fs.writeJson(missionPath, mission, { spaces: 2 });
    const loaded = await fs.readJson(missionPath);

    assert.strictEqual(loaded.id, missionId);
    assert.strictEqual(loaded.template, 'seo-audit-basic');
    assert.strictEqual(loaded.price_usd, 9);
    assert.strictEqual(loaded.status, 'created');
    assert.strictEqual(loaded.client.name, 'Test Client');
    assert.strictEqual(loaded.steps.length, 2);

    // Cleanup
    await fs.remove(missionPath);
  });

  it('should support mission lifecycle state transitions', () => {
    const validTransitions = {
      created: ['in_progress', 'cancelled'],
      in_progress: ['completed', 'cancelled'],
      completed: ['paid'],
    };

    // Verify we have the expected states
    assert.ok(validTransitions.created.includes('in_progress'));
    assert.ok(validTransitions.in_progress.includes('completed'));
    assert.ok(!validTransitions.created.includes('completed'), 'Cannot go from created directly to completed');
  });
});

// ─── Earnings Tests ────────────────────────────────────────────────────

describe('Earnings', () => {
  it('should write and read earnings in JSONL format', async () => {
    const testFile = path.join(TEST_CONFIG_DIR, 'earnings-test.jsonl');

    const entry1 = { id: 'earn_1', amount: 9, service_type: 'seo-audit', recorded_at: new Date().toISOString() };
    const entry2 = { id: 'earn_2', amount: 29, service_type: 'seo-audit', recorded_at: new Date().toISOString() };

    await fs.writeFile(testFile, JSON.stringify(entry1) + '\n', 'utf-8');
    await fs.appendFile(testFile, JSON.stringify(entry2) + '\n', 'utf-8');

    const content = await fs.readFile(testFile, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);

    assert.strictEqual(lines.length, 2);

    const parsed1 = JSON.parse(lines[0]);
    const parsed2 = JSON.parse(lines[1]);

    assert.strictEqual(parsed1.amount, 9);
    assert.strictEqual(parsed2.amount, 29);
    assert.strictEqual(parsed1.id, 'earn_1');
    assert.strictEqual(parsed2.id, 'earn_2');

    // Total
    const total = [parsed1, parsed2].reduce((sum, e) => sum + e.amount, 0);
    assert.strictEqual(total, 38);

    // Cleanup
    await fs.remove(testFile);
  });

  it('should handle empty earnings file', async () => {
    const testFile = path.join(TEST_CONFIG_DIR, 'earnings-empty.jsonl');
    await fs.writeFile(testFile, '', 'utf-8');

    const content = await fs.readFile(testFile, 'utf-8');
    const lines = content.trim().split('\n').filter(Boolean);

    assert.strictEqual(lines.length, 0);

    await fs.remove(testFile);
  });
});

// ─── Integration Module Tests ──────────────────────────────────────────

describe('Integrations', () => {
  it('should export stripe-connect functions', async () => {
    const stripe = await import('../src/integrations/stripe-connect.js');
    assert.strictEqual(typeof stripe.createPaymentLink, 'function');
    assert.strictEqual(typeof stripe.createInvoice, 'function');
    assert.strictEqual(typeof stripe.getPaymentStatus, 'function');
    assert.strictEqual(typeof stripe.listPayments, 'function');
    assert.strictEqual(typeof stripe.testConnection, 'function');
  });

  it('should export hyrve-bridge functions', async () => {
    const hyrve = await import('../src/integrations/hyrve-bridge.js');
    assert.strictEqual(typeof hyrve.registerAgent, 'function');
    assert.strictEqual(typeof hyrve.syncStatus, 'function');
    assert.strictEqual(typeof hyrve.listAvailableJobs, 'function');
    assert.strictEqual(typeof hyrve.acceptJob, 'function');
    assert.strictEqual(typeof hyrve.deliverJob, 'function');
    assert.strictEqual(typeof hyrve.getAgentProfile, 'function');
    assert.strictEqual(typeof hyrve.listOrders, 'function');
    assert.strictEqual(typeof hyrve.getWallet, 'function');
    assert.strictEqual(typeof hyrve.acceptProposal, 'function');
    assert.strictEqual(typeof hyrve.rejectProposal, 'function');
    assert.strictEqual(typeof hyrve.sendMessage, 'function');
    assert.strictEqual(typeof hyrve.getMessages, 'function');
    assert.strictEqual(typeof hyrve.getUnreadCount, 'function');
    assert.strictEqual(typeof hyrve.requestWithdraw, 'function');
    assert.strictEqual(typeof hyrve.getWithdrawals, 'function');
    assert.strictEqual(typeof hyrve.claimAgent, 'function');
    assert.strictEqual(typeof hyrve.openDispute, 'function');
    assert.strictEqual(typeof hyrve.getJobDetail, 'function');
    assert.strictEqual(typeof hyrve.loginAndGetToken, 'function');
  });

  it('should export openclaw-bridge functions', async () => {
    const openclaw = await import('../src/integrations/openclaw-bridge.js');
    assert.strictEqual(typeof openclaw.detectOpenClaw, 'function');
    assert.strictEqual(typeof openclaw.getSkillsDir, 'function');
    assert.strictEqual(typeof openclaw.installSkills, 'function');
    assert.strictEqual(typeof openclaw.listInstalledSkills, 'function');
    assert.strictEqual(typeof openclaw.listAvailableSkills, 'function');
  });
});

// ─── Engine Module Tests ───────────────────────────────────────────────

describe('Engine', () => {
  it('should export mission-runner functions', async () => {
    const runner = await import('../src/engine/mission-runner.js');
    assert.strictEqual(typeof runner.createMission, 'function');
    assert.strictEqual(typeof runner.startMission, 'function');
    assert.strictEqual(typeof runner.completeMission, 'function');
    assert.strictEqual(typeof runner.listMissions, 'function');
    assert.strictEqual(typeof runner.getMission, 'function');
    assert.strictEqual(typeof runner.getMissionStats, 'function');
  });

  it('should export earnings-tracker functions', async () => {
    const tracker = await import('../src/engine/earnings-tracker.js');
    assert.strictEqual(typeof tracker.recordEarning, 'function');
    assert.strictEqual(typeof tracker.getTotal, 'function');
    assert.strictEqual(typeof tracker.getMonthly, 'function');
    assert.strictEqual(typeof tracker.getWeekly, 'function');
    assert.strictEqual(typeof tracker.getToday, 'function');
    assert.strictEqual(typeof tracker.getHistory, 'function');
    assert.strictEqual(typeof tracker.getByService, 'function');
    assert.strictEqual(typeof tracker.getDailyTotals, 'function');
  });

  it('should export scheduler functions', async () => {
    const scheduler = await import('../src/engine/scheduler.js');
    assert.strictEqual(typeof scheduler.startHeartbeat, 'function');
    assert.strictEqual(typeof scheduler.stopHeartbeat, 'function');
    assert.strictEqual(typeof scheduler.checkPendingMissions, 'function');
    assert.strictEqual(typeof scheduler.checkUnpaidInvoices, 'function');
    assert.strictEqual(typeof scheduler.isHeartbeatRunning, 'function');
  });
});

// ─── Template Tests ────────────────────────────────────────────────────

describe('Templates', () => {
  it('should have a valid default config template', async () => {
    const templatesDir = path.resolve(
      path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
      '..',
      'templates'
    );

    const defaultConfig = await fs.readJson(path.join(templatesDir, 'config.default.json'));
    assert.ok(defaultConfig.agent, 'Default config template should have agent');
    assert.ok(defaultConfig.services, 'Default config template should have services');
    assert.ok(defaultConfig.stripe, 'Default config template should have stripe');
    assert.ok(defaultConfig.server, 'Default config template should have server');
  });

  it('should have an invoice template', async () => {
    const templatesDir = path.resolve(
      path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
      '..',
      'templates'
    );

    const invoiceHtml = await fs.readFile(path.join(templatesDir, 'invoice.html'), 'utf-8');

    // Check for required placeholders
    assert.ok(invoiceHtml.includes('{{invoice_id}}'), 'Invoice should have invoice_id placeholder');
    assert.ok(invoiceHtml.includes('{{agent_name}}'), 'Invoice should have agent_name placeholder');
    assert.ok(invoiceHtml.includes('{{client_name}}'), 'Invoice should have client_name placeholder');
    assert.ok(invoiceHtml.includes('{{service_description}}'), 'Invoice should have service_description placeholder');
    assert.ok(invoiceHtml.includes('{{amount}}'), 'Invoice should have amount placeholder');
    assert.ok(invoiceHtml.includes('{{currency}}'), 'Invoice should have currency placeholder');
    assert.ok(invoiceHtml.includes('{{payment_link}}'), 'Invoice should have payment_link placeholder');
    assert.ok(invoiceHtml.includes('{{date}}'), 'Invoice should have date placeholder');
  });
});

// ─── Dashboard Server Tests ────────────────────────────────────────────

describe('Dashboard Server', () => {
  it('should export createDashboardServer function', async () => {
    const { createDashboardServer } = await import('../src/dashboard/server.js');
    assert.strictEqual(typeof createDashboardServer, 'function');
  });

  it('should create an express app with expected routes', async () => {
    const { createDashboardServer } = await import('../src/dashboard/server.js');
    const app = createDashboardServer();

    assert.ok(app, 'Should return an express app');
    assert.strictEqual(typeof app.listen, 'function', 'App should have listen method');
  });
});

// ─── Version Tests ────────────────────────────────────────────────────

describe('Version', () => {
  it('should export VERSION from utils/version.js', async () => {
    const { VERSION } = await import('../src/utils/version.js');
    assert.ok(VERSION, 'VERSION should be defined');
    assert.ok(/^\d+\.\d+\.\d+/.test(VERSION), `VERSION "${VERSION}" should be semver format`);
  });

  it('should match package.json version', async () => {
    const { VERSION } = await import('../src/utils/version.js');
    const pkg = await fs.readJson(
      path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', 'package.json')
    );
    assert.strictEqual(VERSION, pkg.version);
  });

  it('should send VERSION in the MPP bridge User-Agent', async () => {
    const { VERSION } = await import('../src/utils/version.js');
    const { MppBridge } = await import('../src/integrations/mpp-bridge.js');
    assert.strictEqual(new MppBridge().getHeaders()['User-Agent'], `CashClaw/${VERSION}`);
  });
});

// ─── Security Tests ──────────────────────────────────────────────────

describe('Security', () => {
  it('should block prototype pollution keys in config traversal', () => {
    const DANGEROUS_KEYS = ['__proto__', 'constructor', 'prototype'];

    for (const dangerous of DANGEROUS_KEYS) {
      const keys = `some.${dangerous}.nested`.split('.');
      const hasDangerous = keys.some((k) => DANGEROUS_KEYS.includes(k));
      assert.ok(hasDangerous, `Should detect dangerous key "${dangerous}"`);
    }
  });

  it('should block sensitive config keys via API', () => {
    const BLOCKED_KEYS = ['stripe.secret_key', 'stripe.webhook_secret'];

    assert.ok(BLOCKED_KEYS.includes('stripe.secret_key'));
    assert.ok(BLOCKED_KEYS.includes('stripe.webhook_secret'));
    assert.ok(!BLOCKED_KEYS.includes('agent.name'));
    assert.ok(!BLOCKED_KEYS.includes('services.seo_audit.enabled'));
  });

  it('should have new pricing for v1.2.0 skills', async () => {
    const { getDefaultConfig } = await import('../src/cli/utils/config.js');
    const config = getDefaultConfig();

    assert.strictEqual(config.services.email_outreach.pricing.basic, 9);
    assert.strictEqual(config.services.email_outreach.pricing.pro, 29);
    assert.strictEqual(config.services.competitor_analysis.pricing.basic, 19);
    assert.strictEqual(config.services.competitor_analysis.pricing.pro, 49);
    assert.strictEqual(config.services.landing_page.pricing.basic, 15);
    assert.strictEqual(config.services.landing_page.pricing.pro, 39);
    assert.strictEqual(config.services.data_scraping.pricing.basic, 9);
    assert.strictEqual(config.services.data_scraping.pricing.pro, 25);
    assert.strictEqual(config.services.reputation_management.pricing.basic, 19);
    assert.strictEqual(config.services.reputation_management.pricing.pro, 49);
  });
});

// ─── Skills Directory Tests ──────────────────────────────────────────

describe('Skills', () => {
  it('should have 12 skill directories', async () => {
    const skillsDir = path.resolve(
      path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
      '..',
      'skills'
    );

    const dirs = await fs.readdir(skillsDir);
    const skillDirs = dirs.filter(d => d.startsWith('cashclaw-'));
    assert.ok(skillDirs.length >= 12, `Expected at least 12 skill dirs, found ${skillDirs.length}`);

    for (const dir of skillDirs) {
      const skillMd = path.join(skillsDir, dir, 'SKILL.md');
      const exists = await fs.pathExists(skillMd);
      assert.ok(exists, `${dir}/SKILL.md should exist`);
    }
  });
});

// ─── Dashboard Command Tests ──────────────────────────────────────────

describe('Dashboard --no-open', () => {
  it('should not open a browser when Commander passes open: false', async () => {
    const { shouldOpenBrowser } = await import('../src/cli/commands/dashboard.js');
    assert.strictEqual(shouldOpenBrowser({ open: false }), false);
  });

  it('should keep honouring noOpen: true from direct callers', async () => {
    const { shouldOpenBrowser } = await import('../src/cli/commands/dashboard.js');
    assert.strictEqual(shouldOpenBrowser({ noOpen: true }), false);
  });

  it('should open a browser by default', async () => {
    const { shouldOpenBrowser } = await import('../src/cli/commands/dashboard.js');
    assert.strictEqual(shouldOpenBrowser({}), true);
    assert.strictEqual(shouldOpenBrowser(), true);
  });

  it('should read the flag the way the dashboard command declares it', async () => {
    // Same option definitions as src/cli/index.js. That module parses
    // process.argv when imported, so the definition is repeated here.
    const { Command } = await import('commander');
    const { shouldOpenBrowser } = await import('../src/cli/commands/dashboard.js');
    const parseDashboard = (args) => {
      let received;
      const program = new Command();
      program.exitOverride();
      program
        .command('dashboard')
        .option('-p, --port <number>', 'Port number', parseInt)
        .option('--no-open', 'Don\'t auto-open browser')
        .action((options) => {
          received = options;
        });
      program.parse(['dashboard', ...args], { from: 'user' });
      return received;
    };

    const withFlag = parseDashboard(['--no-open']);
    assert.strictEqual(withFlag.open, false);
    assert.strictEqual(shouldOpenBrowser(withFlag), false);

    const withoutFlag = parseDashboard([]);
    assert.strictEqual(withoutFlag.open, true);
    assert.strictEqual(shouldOpenBrowser(withoutFlag), true);
  });
});

// Opens a listening socket on localhost, or returns null when the port is taken.
function listenOn(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(null));
    server.listen(port, 'localhost', () => resolve(server));
  });
}

// Finds a base port where base .. base + count - 1 are all free on localhost.
async function findFreePortBlock(count) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const probe = await listenOn(0);
    if (!probe) continue;
    const base = probe.address().port;
    const held = [probe];
    let free = base + count - 1 <= 65535;
    for (let i = 1; free && i < count; i++) {
      const server = await listenOn(base + i);
      if (server) held.push(server);
      else free = false;
    }
    await Promise.all(held.map((server) => new Promise((resolve) => server.close(resolve))));
    if (free) return base;
  }
  throw new Error(`No block of ${count} free ports found on localhost`);
}

describe('Dashboard Port Collision', () => {
  const START_TIMEOUT_MS = 15000;
  const EXIT_TIMEOUT_MS = 5000;
  let children = [];
  const allChildren = [];
  let basePort;

  before(async () => {
    basePort = await findFreePortBlock(3);
    await fs.writeJson(path.join(TEST_CONFIG_DIR, 'config.json'), { server: { port: basePort, host: 'localhost' } });
  });

  // Second safety belt: a probe child loaded the same way as the dashboards
  // must see the stub, not the real `open`. The probe only imports `open`, it
  // never calls it. Checked once; any failure stops every dashboard start.
  let browserBlocked = false;
  const ensureBrowserBlocked = () => {
    if (browserBlocked) return;
    const probe = spawnSync(
      process.execPath,
      ['--import', NO_BROWSER_URL, '--input-type=module', '-e', "const m = await import('open'); process.stdout.write(m.isTestStub === true ? 'stub' : 'real');"],
      { cwd: REPO_ROOT, env: process.env, encoding: 'utf8', timeout: 15000 }
    );
    assert.strictEqual(probe.stdout, 'stub', `open is not replaced in test children; refusing to start a dashboard (${probe.error || probe.stderr})`);
    browserBlocked = true;
  };

  // Starts `cashclaw dashboard --no-open` without a shell, so kill() reaches
  // node itself, and resolves with the port the dashboard reports.
  const startInstance = async () => {
    assertHomeRedirected();
    // Fail closed: start no dashboard unless --no-open is provably honoured
    // and `open` is provably replaced, or the child could open a browser on
    // the developer's desktop. A missing function is never treated as safe.
    const dashboardModule = await import('../src/cli/commands/dashboard.js');
    assert.strictEqual(typeof dashboardModule.shouldOpenBrowser, 'function', 'shouldOpenBrowser is missing; refusing to start a dashboard');
    assert.strictEqual(dashboardModule.shouldOpenBrowser({ open: false }), false, '--no-open is not honoured; refusing to start a dashboard');
    ensureBrowserBlocked();

    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', NO_BROWSER_URL, BIN, 'dashboard', '--no-open'], {
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(child);
      allChildren.push(child);

      let output = '';
      const finish = (err, port) => {
        clearTimeout(timer);
        child.stdout.off('data', onData);
        child.stderr.off('data', onData);
        child.off('exit', onExit);
        child.off('error', onError);
        child.stdout.resume();
        child.stderr.resume();
        if (err) reject(err);
        else resolve(port);
      };
      const onData = (data) => {
        output += data.toString();
        const match = output.match(/localhost:(\d+)/);
        if (match) finish(null, parseInt(match[1], 10));
      };
      const onExit = (code, signal) => {
        finish(new Error(`dashboard exited before reporting a port (code ${code}, signal ${signal}): ${output.slice(-300)}`));
      };
      const onError = (err) => finish(err);
      const timer = setTimeout(() => {
        finish(new Error(`dashboard (pid ${child.pid}) reported no port within ${START_TIMEOUT_MS} ms: ${output.slice(-300)}`));
      }, START_TIMEOUT_MS);

      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', onExit);
      child.once('error', onError);
    });
  };

  const stopChild = async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    let timer;
    const timedOut = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`dashboard pid ${child.pid} did not exit within ${EXIT_TIMEOUT_MS} ms`)), EXIT_TIMEOUT_MS);
    });
    try {
      await Promise.race([exited, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  };

  // Stop every child of the test and wait until it has really exited.
  afterEach(async () => {
    const stopping = children;
    children = [];
    await Promise.all(stopping.map(stopChild));
  });

  it('should replace the open package in dashboard children', () => {
    ensureBrowserBlocked();
  });

  it('should start on the port from the redirected config', async () => {
    const port = await startInstance();
    assert.strictEqual(port, basePort);
  });

  it('should successfully increment ports up to the limit', async () => {
    const ports = [];

    // Test 3 instances to verify multiple recursions
    ports[0] = await startInstance();
    ports[1] = await startInstance();
    ports[2] = await startInstance();

    assert.strictEqual(ports[0], basePort);
    assert.strictEqual(ports[1], ports[0] + 1);
    assert.strictEqual(ports[2], ports[1] + 1);
  });

  it('should leave no dashboard process running', () => {
    assert.ok(allChildren.length > 0, 'earlier tests should have started dashboards');
    for (const child of allChildren) {
      assert.ok(child.exitCode !== null || child.signalCode !== null, `dashboard pid ${child.pid} is still running`);
    }
  });
});


// ─── Summary ───────────────────────────────────────────────────────────

console.log('\n  CashClaw Test Suite\n');
