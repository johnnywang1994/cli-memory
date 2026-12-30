#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import dotenv from 'dotenv';
import { Command, CommanderError } from 'commander';
import { getUsableDaemonMetadata, invokeDaemonTool, readDaemonMetadata, startDaemon, stopDaemon } from './lib/daemon';

// Priority: existing shell vars > cwd .env > ~/.config/cli-memory/.env > package .env
const envCandidates = [
  path.resolve(process.cwd(), '.env'),
  path.join(os.homedir(), '.config', 'cli-memory', '.env'),
  path.resolve(__dirname, '../.env'),
];
for (const candidate of envCandidates) {
  if (fs.existsSync(candidate)) {
    dotenv.config({ path: candidate, override: false, quiet: true });
  }
}
import {
  captureConversationMemories,
  consolidateMemories,
  deleteMemory,
  deleteTopic,
  exportTopic,
  extractConversationMemories,
  getMemory,
  importTopic,
  listMemories,
  listTopics,
  markMemoryReviewed,
  MEMORY_ROOT,
  REVIEW_MODE_VALUES,
  REVIEW_REASON_VALUES,
  MEMORY_TIER_VALUES,
  MEMORY_TYPE_VALUES,
  migrateTopicSchema,
  mergeMemory,
  pruneMemories,
  reindexTopic,
  reflectTopic,
  requireTopicKey,
  reviewMemories,
  retrieveContext,
  searchMemories,
  storeMemory,
  supersedeMemory,
  updateMemory,
} from './lib/memory';
import { startServer } from './lib/memory-server';
import { installSkill } from './lib/skill-installer';
import {
  deleteDocSource,
  deleteDocs,
  indexDocContent,
  indexDocs,
  listDocCollections,
  listDocs,
  searchDocs,
} from './lib/docs';
import { invokeTool as invokeSharedTool } from './lib/tool-registry';
import { formatCodeLocations, formatCodeOutline, locateCode, outlineCode } from './lib/code-locator';

type MemoryCommandOptions = {
  topic?: string;
  summary?: string;
  memoryType?: string;
  importance?: number;
  tags?: string;
  people?: string;
  status?: string;
  confidence?: number;
  validFrom?: string;
  with?: string;
  sourceConversation?: string;
  source?: string;
  title?: string;
  format?: 'text' | 'html';
  input?: string;
  file?: string;
  output?: string;
  mode?: 'merge' | 'replace' | 'default' | 'stale' | 'all';
  searchMode?: 'vector' | 'fts' | 'hybrid';
  rerank?: boolean;
  regenerateIds?: boolean;
  allowLowImportance?: boolean;
  skipSimilar?: number;
  minImportance?: number;
  anchorLimit?: number;
  followupLimit?: number;
  maxImportance?: number;
  maxAgeDays?: number;
  maxAccessCount?: number;
  excludeMemoryTypes?: string;
  apply?: boolean;
  accessCount?: number;
  decay?: number;
  version?: number;
  limit?: number;
  offset?: number;
  olderThanDays?: number;
  touch?: boolean;
  stdin?: boolean;
  reason?: string;
  memoryTypes?: string;
  tiers?: string;
  createdAfter?: string;
  createdBefore?: string;
  updatedAfter?: string;
  updatedBefore?: string;
  replace?: boolean;
  siblings?: number;
  full?: boolean;
  daemon?: boolean;
  includeReviewed?: boolean;
};

const program = new Command();
program.exitOverride().configureOutput({ outputError: () => {} });

function withTopicOption<T extends Command>(command: T, description: string) {
  return command.requiredOption('-t, --topic <topicKey>', description);
}

const MEMORY_TOOL_SPECS = [
  { name: 'list-topics', description: 'List all topic partitions', input: [] },
  { name: 'delete-topic', description: 'Delete one topic and all its memories', input: ['topicKey'] },
  { name: 'store-memory', description: 'Store one memory', input: ['topicKey', 'content'] },
  { name: 'list-memories', description: 'List memories under a topic', input: ['topicKey'] },
  { name: 'search-memories', description: 'Search memories under a topic', input: ['topicKey', 'query'] },
  { name: 'retrieve-context', description: 'Run anchor plus follow-up retrieval for complex queries', input: ['topicKey', 'query'] },
  { name: 'rerank', description: 'Rank up to 12 candidate strings by relevance using the local multilingual model', input: ['query', 'candidates'] },
  { name: 'review-memories', description: `Review memory candidates in ${REVIEW_MODE_VALUES.join('/')} mode`, input: ['topicKey'] },
  { name: 'mark-memory-reviewed', description: 'Mark one memory as explicitly reviewed', input: ['topicKey', 'memoryId'] },
  { name: 'get-memory', description: 'Get one memory by id', input: ['topicKey', 'id'] },
  { name: 'update-memory', description: 'Update one memory', input: ['topicKey', 'id'] },
  { name: 'supersede-memory', description: 'Supersede an old memory with a new or existing replacement', input: ['topicKey', 'oldId'] },
  { name: 'delete-memory', description: 'Delete one memory by id', input: ['topicKey', 'id'] },
  { name: 'merge-memory', description: 'Merge source memory into target memory', input: ['topicKey', 'targetId', 'sourceId'] },
  { name: 'consolidate-memories', description: 'Find or apply duplicate merges', input: ['topicKey'] },
  { name: 'reflect-topic', description: 'Generate reflection from durable memories', input: ['topicKey'] },
  { name: 'extract-conversation', description: 'Extract memory candidates from dialogue', input: ['topicKey', 'conversation'] },
  { name: 'capture-conversation', description: 'Extract and persist memories from dialogue', input: ['topicKey', 'conversation'] },
  { name: 'export-topic', description: 'Export one topic as JSON', input: ['topicKey'] },
  { name: 'import-topic', description: 'Import topic JSON backup', input: ['topicKey', 'memories'] },
  { name: 'migrate-topic-schema', description: 'Repair one topic table after a breaking schema change', input: ['topicKey'] },
  { name: 'reindex-topic', description: 'Rebuild vectors for one topic under the active embedding config', input: ['topicKey'] },
  { name: 'prune-memories', description: 'Preview or delete low-value memories', input: ['topicKey'] },
  { name: 'index-docs', description: 'Index local files, directories, or http/https URLs into a doc collection', input: ['topicKey', 'paths'] },
  { name: 'index-doc-content', description: 'Index raw text/HTML content into a doc collection (for MCP Chrome extracted content)', input: ['topicKey', 'content'] },
  { name: 'search-docs', description: 'Search chunks inside a doc collection', input: ['topicKey', 'query'] },
  { name: 'list-docs', description: 'List sources indexed in a doc collection', input: ['topicKey'] },
  { name: 'delete-docs', description: 'Delete one doc collection and all its chunks', input: ['topicKey'] },
] as const;

program
  .name('cli-memory')
  .description('manage topic-scoped memories for daily conversations and agent workflows');

program
  .command('root')
  .description('show memory storage root')
  .action(() => {
    printJson({ ok: true, memoryRoot: MEMORY_ROOT });
  });

const skillCommand = program.command('skill').description('manage the bundled agent skill');

skillCommand
  .command('install <target>')
  .description('install the cli-memory skill for opencode, claude, codex, or copilot')
  .option('--force', 'atomically overwrite a different SKILL.md')
  .action(async (target: string, options: { force?: boolean }) => {
    const result = await installSkill(target, { force: options.force });
    printJson({ ok: true, ...result });
  });

const topicCommand = program.command('topic').description('manage named memory topics');

topicCommand
  .command('list')
  .description('list topics with memory counts')
  .action(async () => {
    printJson({ ok: true, ...await invokeCliTool('list-topics', {}) });
  });

topicCommand
  .command('delete <topicKey>')
  .description('delete a topic and all memories under it')
  .action(async (topicKey: string) => {
    printJson({ ok: true, ...await invokeCliTool('delete-topic', { topicKey }) });
  });

program
  .command('tools [toolName]')
  .description('list machine-callable memory tools')
  .action((toolName?: string) => {
    const tools = toolName
      ? MEMORY_TOOL_SPECS.filter((tool) => tool.name === toolName)
      : MEMORY_TOOL_SPECS;
    printJson({ ok: true, tools });
  });

withTopicOption(
  program
    .command('store [content]')
  .description('store a memory under a topic')
  .option('-s, --summary <text>', 'summary for the memory')
  .option('-m, --memory-type <type>', `memory type: ${MEMORY_TYPE_VALUES.join(', ')}`)
  .option('-i, --importance <number>', 'importance from 0 to 10', parseNumber)
  .option('--tags <csv>', 'comma-separated tags')
  .option('--people <csv>', 'comma-separated people')
  .option('--status <status>', 'status label')
  .option('--confidence <number>', 'confidence from 0 to 1', parseNumber)
  .option('--source-conversation <id>', 'source conversation id')
  .option('--source <source>', 'manual source label')
  .option('--access-count <number>', 'starting access count', parseInteger)
  .option('--decay <number>', 'decay from 0 to 1', parseNumber)
  .option('--version <number>', 'initial version', parseInteger)
  .option('--allow-low-importance', 'compatibility flag for older low-importance write flows')
  .option('--stdin', 'read content from stdin'),
  'topic scope to store into'
)
  .action(async (content: string | undefined, options: MemoryCommandOptions) => {
    const finalContent = await resolveContent(content, options.stdin);
    const result = await invokeCliTool('store-memory', {
      topicKey: requireTopicKey(options.topic),
      content: finalContent,
      summary: options.summary,
      memoryType: options.memoryType,
      importance: options.importance,
      tags: parseCsv(options.tags),
      people: parseCsv(options.people),
      status: options.status,
      confidence: options.confidence,
      sourceConversation: options.sourceConversation,
      source: options.source,
      accessCount: options.accessCount,
      decay: options.decay,
      version: options.version,
      allowLowImportance: options.allowLowImportance,
    });
    printJson({ ok: true, ...result });
  });

withTopicOption(
  program
    .command('extract [conversation]')
    .description('extract memory candidates from a conversation without saving')
    .option('-l, --limit <number>', 'candidate limit', parseInteger)
    .option('--min-importance <number>', 'minimum importance', parseNumber)
    .option('--skip-similar <number>', 'skip candidates with similarity at or above this threshold', parseNumber)
    .option('--source-conversation <id>', 'source conversation id')
    .option('--source <source>', 'manual source label')
    .option('--stdin', 'read conversation from stdin'),
  'topic scope to extract into'
)
  .action(async (conversation: string | undefined, options: MemoryCommandOptions) => {
    const finalConversation = await resolveContent(conversation, options.stdin);
    const result = await invokeCliTool('extract-conversation', { topicKey: requireTopicKey(options.topic), conversation: finalConversation, limit: options.limit, minImportance: options.minImportance, skipSimilar: options.skipSimilar, sourceConversation: options.sourceConversation, source: options.source });
    printJson({ ok: true, ...result });
  });

withTopicOption(
  program
    .command('capture [conversation]')
    .description('extract and save memories from a conversation')
    .option('-l, --limit <number>', 'candidate limit', parseInteger)
    .option('--min-importance <number>', 'minimum importance', parseNumber)
    .option('--skip-similar <number>', 'skip candidates with similarity at or above this threshold', parseNumber)
    .option('-m, --memory-type <type>', `memory type: ${MEMORY_TYPE_VALUES.join(', ')}`)
    .option('-i, --importance <number>', 'importance from 0 to 10', parseNumber)
    .option('--tags <csv>', 'comma-separated tags')
    .option('--people <csv>', 'comma-separated people')
    .option('--status <status>', 'status label')
    .option('--confidence <number>', 'confidence from 0 to 1', parseNumber)
    .option('--source-conversation <id>', 'source conversation id')
    .option('--source <source>', 'manual source label')
    .option('--allow-low-importance', 'compatibility flag for older low-importance write flows')
    .option('--stdin', 'read conversation from stdin'),
  'topic scope to capture into'
)
  .action(async (conversation: string | undefined, options: MemoryCommandOptions) => {
    const finalConversation = await resolveContent(conversation, options.stdin);
    const result = await invokeCliTool('capture-conversation', { topicKey: requireTopicKey(options.topic), conversation: finalConversation, limit: options.limit, minImportance: options.minImportance, skipSimilar: options.skipSimilar, memoryType: options.memoryType, importance: options.importance, tags: parseCsv(options.tags), people: parseCsv(options.people), status: options.status, confidence: options.confidence, sourceConversation: options.sourceConversation, source: options.source, allowLowImportance: options.allowLowImportance });
    printJson({ ok: true, ...result });
  });

withTopicOption(
  program
    .command('export')
    .description('export one topic as JSON backup')
    .option('-o, --output <path>', 'write export JSON to file instead of stdout summary only'),
  'topic scope to export'
)
  .action(async (options: MemoryCommandOptions) => {
    const topicKey = requireTopicKey(options.topic);
    const exported = await invokeCliTool('export-topic', { topicKey }) as Awaited<ReturnType<typeof exportTopic>>;
    if (options.output) {
      fs.writeFileSync(options.output, `${JSON.stringify(exported, null, 2)}\n`, 'utf-8');
      printJson({ ok: true, topicKey, output: options.output, memoryCount: exported.memoryCount });
      return;
    }
    printJson({ ok: true, ...exported });
  });

withTopicOption(
  program
    .command('import [input]')
    .description('import topic memories from JSON string, file, or stdin')
    .option('-f, --file <path>', 'read import JSON from file')
    .option('--mode <mode>', 'import mode: merge or replace')
    .option('--regenerate-ids', 'assign new ids while importing')
    .option('--skip-similar <number>', 'skip merged imports at or above this similarity', parseNumber)
    .option('--stdin', 'read import JSON from stdin'),
  'target topic to import into'
)
  .action(async (input: string | undefined, options: MemoryCommandOptions) => {
    const rawInput = await resolveJsonInput(input, options);
    const payload = parseJsonObject(rawInput, 'import payload');
    const result = await invokeCliTool('import-topic', { ...payload, topicKey: requireTopicKey(options.topic), mode: options.mode, regenerateIds: options.regenerateIds, skipSimilar: options.skipSimilar });
    printJson({ ok: true, ...result });
  });

withTopicOption(
  program
    .command('migrate-schema')
    .description('repair one topic table after a breaking schema change'),
  'topic scope to repair'
)
  .action(async (options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('migrate-topic-schema', { topicKey: requireTopicKey(options.topic) }) });
  });

withTopicOption(
  program
    .command('reindex')
    .description('rebuild vectors for one topic under the active embedding config')
    .option('--mode <mode>', 'reindex mode: stale or all')
    .option('-l, --limit <number>', 'result limit', parseInteger)
    .option('-o, --offset <number>', 'result offset', parseInteger),
  'topic scope to reindex'
)
  .action(async (options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('reindex-topic', { topicKey: requireTopicKey(options.topic), mode: options.mode, limit: options.limit, offset: options.offset }) });
  });

withTopicOption(
  program
    .command('prune')
    .description('preview or delete low-value memories')
    .option('--max-importance <number>', 'prune memories with importance at or below this threshold', parseNumber)
    .option('--max-age-days <number>', 'prune memories older than this many days', parseNumber)
    .option('--max-access-count <number>', 'prune memories with access count at or below this threshold', parseNumber)
    .option('--memory-types <csv>', 'only prune these memory types')
    .option('--exclude-memory-types <csv>', 'never prune these memory types')
    .option('--apply', 'delete matching memories instead of dry run'),
  'topic scope to prune'
)
  .action(async (options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('prune-memories', { topicKey: requireTopicKey(options.topic), maxImportance: options.maxImportance, maxAgeDays: options.maxAgeDays, maxAccessCount: options.maxAccessCount, memoryTypes: parseCsv(options.memoryTypes), excludeMemoryTypes: parseCsv(options.excludeMemoryTypes), dryRun: !options.apply }) });
  });

program
  .command('call <toolName> [input]')
  .description('invoke memory tools with JSON payload for agent automation')
  .option('-f, --file <path>', 'read JSON payload from file')
  .option('--stdin', 'read JSON payload from stdin')
  .action(async (toolName: string, input: string | undefined, options: MemoryCommandOptions) => {
    const rawInput = await resolveJsonInput(input, options, '{}');
    const payload = parseJsonObject(rawInput, `${toolName} payload`);
    const result = await invokeCliTool(toolName, payload);
    printJson({ ok: true, tool: toolName, ...result });
  });

program
  .command('rerank [input]')
  .description('rank supplied candidates locally from a JSON payload')
  .option('-f, --file <path>', 'read JSON payload from file')
  .option('--stdin', 'read JSON payload from stdin')
  .action(async (input: string | undefined, options: MemoryCommandOptions) => {
    const rawInput = await resolveJsonInput(input, options, '{}');
    const payload = parseJsonObject(rawInput, 'rerank payload');
    printJson({ ok: true, ...await callMemoryTool('rerank', payload) });
  });

let codeCommandUsesTextErrors = false;
const code = program
  .command('code')
  .description('locate, outline, or read code in the current checkout')
  .exitOverride(error => {
    codeCommandUsesTextErrors = true;
    throw error;
  })
  .hook('preAction', () => { codeCommandUsesTextErrors = true; })
  .addHelpText('after', `
Workflow:
  1. Know the directory? Run \`cli-memory code outline <path>\` to list symbols and line ranges.
  2. Otherwise run one or two targeted \`cli-memory code locate <query> --keywords "..."\`.
  3. Batch related ranges into one \`cli-memory code read\` call, e.g.
     cli-memory code read 'src/a.ts:10-40
src/b.ts:1-30'
  Prefer narrow symbol ranges and the default 24 KiB budget; avoid reading whole
  files unless they are small.`);

code
  .command('locate <query>')
  .description('find and locally rerank implementation locations with cx and ripgrep')
  .allowExcessArguments(false)
  .option('--keywords <words>', 'likely code identifiers, separated by spaces')
  .option('--literal <text>', 'search exact text ignoring case (repeatable)', (text: string, literals: string[]) => [...literals, text], [])
  .option('--path <path>', 'limit results to a file or directory in the checkout', '.')
  .option('--no-rg', 'use cx alone when this environment cannot run rg')
  .option('--include-declarations', 'include .d.ts declaration files in results')
  .option('--include-tests', 'include test files and test directories in results')
  .option('--format <format>', 'grouped text only', 'text')
  .option('-l, --limit <number>', 'maximum locations to return (1–12)', '6')
  .addHelpText('after', `
Workflow tip: use \`code outline <path>\` when you already know the area; one
targeted locate is usually enough, then batch narrow \`code read\` ranges.`)
  .action(async (query: string, options: {
    keywords?: string; literal: string[]; path: string; rg: boolean;
    includeDeclarations?: boolean; includeTests?: boolean; format: string; limit: string;
  }) => {
    const args = process.argv.slice(4);
    const valueOptions = new Set(['--keywords', '--literal', '--path', '--format', '--limit', '-l']);
    for (const [index, arg] of args.entries()) {
      if (arg === '--') break;
      if (valueOptions.has(arg) && args[index + 1]?.startsWith('-')) {
        throw new Error(`Use ${arg}=VALUE when VALUE starts with a dash.`);
      }
    }
    if (!query.trim()) throw new Error('query must not be empty');
    if (options.format !== 'text') throw new Error('format must be text');
    if (!/^[0-9]+$/.test(options.limit)) throw new Error('limit must be an integer from 1 to 12');
    const result = await locateCode(query, options.keywords ?? '', options.path, Number(options.limit), {
      literals: options.literal,
      useRg: options.rg,
      includeDeclarations: options.includeDeclarations,
      includeTests: options.includeTests,
    });
    process.stdout.write(`${formatCodeLocations(result)}\n`);
  });

code
  .command('outline <path>')
  .description('list symbols and line ranges in a file or directory (recursively) with cx')
  .allowExcessArguments(false)
  .option('--include-declarations', 'include .d.ts declaration files in results')
  .option('--include-tests', 'include test files and test directories in results')
  .option('-l, --limit <number>', 'maximum symbols to return (1–500)', '200')
  .option('-d, --depth <number>', 'maximum directory depth to recurse (0–10)', '4')
  .addHelpText('after', `
Workflow tip: start here when you know the area, then batch narrow \`code read\`
ranges for the symbols you need instead of reading whole files.`)
  .action(async (directory: string, options: {
    includeDeclarations?: boolean; includeTests?: boolean; limit: string; depth: string;
  }) => {
    if (!/^[0-9]+$/.test(options.limit)) throw new Error('limit must be an integer from 1 to 500');
    if (!/^[0-9]+$/.test(options.depth)) throw new Error('depth must be an integer from 0 to 10');
    const result = await outlineCode(directory, {
      includeDeclarations: options.includeDeclarations,
      includeTests: options.includeTests,
      limit: Number(options.limit),
      depth: Number(options.depth),
    });
    process.stdout.write(`${formatCodeOutline(result)}\n`);
  });

code
  .command('read <expressions...>')
  .description('read known source ranges as numbered text (requires Bun on supported macOS or Linux)')
  .addHelpText('after', [
    '',
    'Expression format (one per line, up to 8 ranges total):',
    '  path:start-end       e.g. src/settings.ts:10-30',
    '  path:line            e.g. src/settings.ts:42',
    '  path:start-end,line  multiple ranges in one file',
    '  path                 whole file',
    '',
    'Examples:',
    "  cli-memory code read 'src/settings.ts:10-30,42",
    "src/cache.ts:70-95'",
    '  cli-memory code read src/a.ts:1-40 src/b.ts:1-80',
    '  cli-memory code read src/small.ts',
    '',
    'Workflow tip: batch up to 8 ranges across files in one call. Keep the default',
    '24 KiB budget and read narrow symbol ranges instead of whole files.',
  ].join('\n'))
  .option('--max-bytes <number>', 'shared output budget in bytes (default 24576; maximum 49152)')
  .action(async (expressions: string[], options: { maxBytes?: string }) => {
    const expression = expressions.join('\n');
    // Bun consumes the delimiter immediately after the script.
    const args = [path.resolve(__dirname, '../runtime/read-ranges/cli.mjs'), '--'];
    if (options.maxBytes !== undefined) args.push('--max-bytes', options.maxBytes);
    args.push('--', expression);
    process.exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn('bun', args, { stdio: 'inherit' });
      child.once('error', (error: NodeJS.ErrnoException) => {
        reject(error.code === 'ENOENT' ? new Error('Bun was not found on PATH. Install Bun to use code read.') : error);
      });
      child.once('close', code => resolve(code ?? 1));
    });
  });

withTopicOption(
  program
    .command('list')
  .description('list memories in a topic')
  .option('-l, --limit <number>', 'result limit', parseInteger)
  .option('-o, --offset <number>', 'result offset', parseInteger)
  .option('--memory-types <csv>', 'comma-separated memory types')
  .option('--tiers <csv>', `comma-separated tiers: ${MEMORY_TIER_VALUES.join(', ')}`)
  .option('--tags <csv>', 'comma-separated tags')
  .option('--people <csv>', 'comma-separated people')
  .option('--status <csv>', 'comma-separated statuses')
  .option('--min-importance <number>', 'minimum importance', parseNumber)
  .option('--touch', 'update access stats for returned items')
  .option('--created-after <iso>', 'only memories created at or after this ISO date')
  .option('--created-before <iso>', 'only memories created at or before this ISO date')
  .option('--updated-after <iso>', 'only memories updated at or after this ISO date')
  .option('--updated-before <iso>', 'only memories updated at or before this ISO date'),
  'topic scope to list'
)
  .action(async (options: MemoryCommandOptions & { minImportance?: number }) => {
    printJson({ ok: true, ...await invokeCliTool('list-memories', {
      topicKey: requireTopicKey(options.topic),
      limit: options.limit,
      offset: options.offset,
      memoryTypes: parseCsv(options.memoryTypes),
      tiers: parseCsv(options.tiers),
      tags: parseCsv(options.tags),
      people: parseCsv(options.people),
      status: parseCsv(options.status),
      minImportance: options.minImportance,
      createdAfter: options.createdAfter,
      createdBefore: options.createdBefore,
      updatedAfter: options.updatedAfter,
      updatedBefore: options.updatedBefore,
      touch: Boolean(options.touch),
    }) });
  });

withTopicOption(
  program
    .command('search <query>')
  .description('search memories in a topic')
  .option('-l, --limit <number>', 'result limit', parseInteger)
  .option('--search-mode <mode>', 'search mode: vector, fts, or hybrid')
  .option('--rerank', 'apply local multilingual reranking')
  .option('--memory-types <csv>', 'comma-separated memory types')
  .option('--tiers <csv>', `comma-separated tiers: ${MEMORY_TIER_VALUES.join(', ')}`)
  .option('--tags <csv>', 'comma-separated tags')
  .option('--people <csv>', 'comma-separated people')
  .option('--status <csv>', 'comma-separated statuses')
  .option('--min-importance <number>', 'minimum importance', parseNumber)
  .option('--no-touch', 'do not update access stats for returned items')
  .option('--created-after <iso>', 'only memories created at or after this ISO date')
  .option('--created-before <iso>', 'only memories created at or before this ISO date')
  .option('--updated-after <iso>', 'only memories updated at or after this ISO date')
  .option('--updated-before <iso>', 'only memories updated at or before this ISO date'),
  'topic scope to search'
)
  .action(async (query: string, options: MemoryCommandOptions & { minImportance?: number }) => {
    printJson({ ok: true, ...await invokeCliTool('search-memories', {
      topicKey: requireTopicKey(options.topic),
      query,
      limit: options.limit,
      memoryTypes: parseCsv(options.memoryTypes),
      tiers: parseCsv(options.tiers),
      tags: parseCsv(options.tags),
      people: parseCsv(options.people),
      status: parseCsv(options.status),
      minImportance: options.minImportance,
      createdAfter: options.createdAfter,
      createdBefore: options.createdBefore,
      updatedAfter: options.updatedAfter,
      updatedBefore: options.updatedBefore,
      touch: options.touch !== false,
      mode: options.searchMode,
      rerank: options.rerank,
    }) });
  });

withTopicOption(
  program
    .command('retrieve-context <query>')
    .description('run anchor and follow-up retrieval for complex queries')
    .option('--anchor-limit <number>', 'anchor result limit', parseInteger)
    .option('--followup-limit <number>', 'follow-up result limit per memory type', parseInteger)
    .option('--min-importance <number>', 'minimum importance', parseNumber)
    .option('--tiers <csv>', `comma-separated tiers: ${MEMORY_TIER_VALUES.join(', ')}`)
    .option('--rerank', 'apply local multilingual reranking')
    .option('--no-touch', 'do not update access stats for anchor retrieval'),
  'topic scope to retrieve from'
)
  .action(async (query: string, options: MemoryCommandOptions & { anchorLimit?: number; followupLimit?: number }) => {
    printJson({ ok: true, ...await invokeCliTool('retrieve-context', { topicKey: requireTopicKey(options.topic), query, anchorLimit: options.anchorLimit, followupLimit: options.followupLimit, minImportance: options.minImportance, tiers: parseCsv(options.tiers), touch: options.touch !== false, rerank: options.rerank }) });
  });

withTopicOption(
  program
    .command('review')
    .description('return a small ranked batch of memories worth human review')
    .option('-l, --limit <number>', 'result limit', parseInteger)
    .option('-o, --offset <number>', 'result offset', parseInteger)
    .option('--mode <mode>', `review mode: ${REVIEW_MODE_VALUES.join(' or ')}`)
    .option('--reason <csv>', `review reasons: ${REVIEW_REASON_VALUES.join(', ')}`)
    .option('--older-than-days <number>', 'old-review threshold in days', parseInteger)
    .option('--min-importance <number>', 'minimum importance', parseNumber)
    .option('--memory-types <csv>', 'comma-separated memory types')
    .option('--tiers <csv>', `comma-separated tiers: ${MEMORY_TIER_VALUES.join(', ')}`)
    .option('--status <csv>', 'comma-separated statuses')
    .option('--include-reviewed', 'include recently reviewed memories'),
  'topic scope to review'
)
  .action(async (options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('review-memories', {
      topicKey: requireTopicKey(options.topic),
      limit: options.limit,
      offset: options.offset,
      mode: options.mode,
      reasons: parseCsv(options.reason),
      olderThanDays: options.olderThanDays,
      minImportance: options.minImportance,
      memoryTypes: parseCsv(options.memoryTypes),
      tiers: parseCsv(options.tiers),
      status: parseCsv(options.status),
      includeReviewed: Boolean(options.includeReviewed),
    }) });
  });

withTopicOption(
  program
    .command('get <id>')
  .description('get one memory by id')
  .option('--no-touch', 'do not update access stats'),
  'topic scope to read from'
)
  .action(async (id: string, options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('get-memory', { topicKey: requireTopicKey(options.topic), id, touch: options.touch !== false }) });
  });

withTopicOption(
  program
    .command('reviewed <id>')
    .description('mark one memory as explicitly reviewed'),
  'topic scope to review in'
)
  .action(async (memoryId: string, options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('mark-memory-reviewed', { topicKey: requireTopicKey(options.topic), memoryId }) });
  });

withTopicOption(
  program
    .command('update <id> [content]')
  .description('update one memory by id')
  .option('-s, --summary <text>', 'new summary')
  .option('-m, --memory-type <type>', `memory type: ${MEMORY_TYPE_VALUES.join(', ')}`)
  .option('-i, --importance <number>', 'importance from 0 to 10', parseNumber)
  .option('--tags <csv>', 'comma-separated tags')
  .option('--people <csv>', 'comma-separated people')
  .option('--status <status>', 'status label')
  .option('--confidence <number>', 'confidence from 0 to 1', parseNumber)
  .option('--source-conversation <id>', 'source conversation id')
  .option('--source <source>', 'manual source label')
  .option('--access-count <number>', 'access count override', parseInteger)
  .option('--decay <number>', 'decay from 0 to 1', parseNumber)
  .option('--version <number>', 'version override', parseInteger)
  .option('--stdin', 'read content from stdin'),
  'topic scope to update in'
)
  .action(async (id: string, content: string | undefined, options: MemoryCommandOptions) => {
    const nextContent = options.stdin ? await resolveContent(content, true) : content;
    printJson({ ok: true, ...await invokeCliTool('update-memory', {
      topicKey: requireTopicKey(options.topic),
      id,
      content: nextContent,
      summary: options.summary,
      memoryType: options.memoryType,
      importance: options.importance,
      tags: parseCsv(options.tags),
      people: parseCsv(options.people),
      status: options.status,
      confidence: options.confidence,
      sourceConversation: options.sourceConversation,
      source: options.source,
      accessCount: options.accessCount,
      decay: options.decay,
      version: options.version,
    }) });
  });

withTopicOption(
  program
    .command('supersede <oldId> [content]')
    .description('supersede one memory with a new or existing replacement memory')
    .option('--with <newId>', 'use an existing replacement memory id')
    .option('--stdin', 'read replacement content from stdin')
    .option('-m, --memory-type <type>', `memory type: ${MEMORY_TYPE_VALUES.join(', ')}`)
    .option('-i, --importance <number>', 'importance from 0 to 10', parseNumber)
    .option('--tags <csv>', 'comma-separated tags')
    .option('--people <csv>', 'comma-separated people')
    .option('--confidence <number>', 'confidence from 0 to 1', parseNumber)
    .option('--valid-from <iso>', 'override the replacement memory valid-from timestamp'),
  'topic scope to supersede in'
)
  .action(async (oldId: string, content: string | undefined, options: MemoryCommandOptions) => {
    const replacementId = options.with?.trim();
    const hasInlineContent = Boolean(content?.trim());
    const wantsStdin = Boolean(options.stdin);
    if (replacementId && (hasInlineContent || wantsStdin)) {
      throw new Error('content and --with cannot be used together');
    }

    const replacementContent = replacementId ? undefined : await resolveContent(content, wantsStdin);
    printJson({ ok: true, ...await invokeCliTool('supersede-memory', {
      topicKey: requireTopicKey(options.topic),
      oldId,
      content: replacementContent,
      newId: replacementId,
      memoryType: options.memoryType,
      importance: options.importance,
      tags: parseCsv(options.tags),
      people: parseCsv(options.people),
      confidence: options.confidence,
      validFrom: options.validFrom,
    }) });
  });

withTopicOption(
  program
    .command('merge <targetId> <sourceId>')
  .description('merge one memory into another')
  .option('-s, --summary <text>', 'merged summary override')
  .option('-m, --memory-type <type>', `memory type: ${MEMORY_TYPE_VALUES.join(', ')}`)
  .option('-i, --importance <number>', 'importance from 0 to 10', parseNumber)
  .option('--tags <csv>', 'comma-separated tags')
  .option('--people <csv>', 'comma-separated people')
  .option('--status <status>', 'status label')
  .option('--confidence <number>', 'confidence from 0 to 1', parseNumber)
  .option('--source-conversation <id>', 'source conversation id')
  .option('--source <source>', 'manual source label')
  .option('--decay <number>', 'decay from 0 to 1', parseNumber),
  'topic scope to merge in'
)
  .action(async (targetId: string, sourceId: string, options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('merge-memory', {
      topicKey: requireTopicKey(options.topic),
      targetId,
      sourceId,
      summary: options.summary,
      memoryType: options.memoryType,
      importance: options.importance,
      tags: parseCsv(options.tags),
      people: parseCsv(options.people),
      status: options.status,
      confidence: options.confidence,
      sourceConversation: options.sourceConversation,
      source: options.source,
      decay: options.decay,
    }) });
  });

withTopicOption(
  program
    .command('consolidate')
    .description('find likely duplicate or overlapping memories')
    .option('-l, --limit <number>', 'candidate limit', parseInteger)
    .option('--min-similarity <number>', 'minimum similarity from 0 to 1', parseNumber)
    .option('--max-merges <number>', 'maximum merges to perform', parseInteger)
    .option('--apply', 'apply merges instead of dry run'),
  'topic scope to consolidate'
)
  .action(async (options: MemoryCommandOptions & { minSimilarity?: number; maxMerges?: number; apply?: boolean }) => {
    printJson({ ok: true, ...await invokeCliTool('consolidate-memories', { topicKey: requireTopicKey(options.topic), limit: options.limit, minSimilarity: options.minSimilarity, dryRun: !options.apply, maxMerges: options.maxMerges }) });
  });

withTopicOption(
  program
    .command('reflect')
    .description('build a reflection summary from durable memories')
    .option('-l, --limit <number>', 'memory scan limit', parseInteger)
    .option('--min-importance <number>', 'minimum importance', parseNumber)
    .option('--save', 'save reflection as a memory'),
  'topic scope to reflect'
)
  .action(async (options: MemoryCommandOptions & { minImportance?: number; save?: boolean }) => {
    printJson({ ok: true, ...await invokeCliTool('reflect-topic', { topicKey: requireTopicKey(options.topic), minImportance: options.minImportance, save: Boolean(options.save), limit: options.limit }) });
  });

withTopicOption(
  program
    .command('delete <id>')
  .description('delete one memory by id')
  ,
  'topic scope to delete from'
)
  .action(async (id: string, options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('delete-memory', { topicKey: requireTopicKey(options.topic), id }) });
  });

program
  .command('serve')
  .description('start the memory API and web console')
  .option('-p, --port <number>', 'API/listen port (default: 3456)', parsePort)
  .option('--host <host>', 'listen host (default: 127.0.0.1)')
  .option('--dev', 'run the API and Vite development server')
  .option('--ui-port <number>', 'Vite development port (default: 5173)', parsePort)
  .option('--api-only', 'serve only the REST API')
  .option('--daemon', 'start the server in the background')
  .action(async (options: { port?: number; host?: string; dev?: boolean; uiPort?: number; apiOnly?: boolean; daemon?: boolean }) => {
    if (options.daemon) {
      const metadata = await startDaemon(process.argv[1] as string, { port: options.port, host: options.host, dev: options.dev, uiPort: options.uiPort, apiOnly: options.apiOnly });
      printJson({ ok: true, daemon: true, ...metadata });
      return;
    }
    await startServer(options);
  });

program
  .command('status')
  .description('show daemon status')
  .action(async () => {
    const metadata = await readDaemonMetadata();
    const usable = await getUsableDaemonMetadata();
    printJson({ ok: true, running: Boolean(usable), daemon: metadata, usable: Boolean(usable) });
  });

program
  .command('stop')
  .description('stop the background daemon')
  .action(async () => {
    printJson({ ok: true, ...await stopDaemon() });
  });

const docCommand = program.command('doc').description('index and search documents');

docCommand
  .command('index <paths...>')
  .description('index files, directories, or http/https URLs into a doc collection')
  .requiredOption('-t, --topic <topicKey>', 'doc collection scope')
  .option('--replace', 're-index sources even when unchanged')
  .action(async (paths: string[], options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('index-docs', { topicKey: requireTopicKey(options.topic), paths, replace: options.replace }) });
  });

docCommand
  .command('search <query>')
  .description('search chunks inside a doc collection')
  .requiredOption('-t, --topic <topicKey>', 'doc collection scope')
  .option('-l, --limit <number>', 'result limit', parseInteger)
  .option('--source <text>', 'only chunks whose source path contains this text')
  .option('--siblings <number>', 'include N sibling chunks on each side of matched chunks', parseInteger)
  .option('--full', 'expand matched sources to their full indexed contents')
  .option('--rerank', 'apply local multilingual reranking')
  .action(async (query: string, options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('search-docs', { topicKey: requireTopicKey(options.topic), query, limit: options.limit, source: options.source, siblings: options.siblings, full: options.full, rerank: options.rerank }) });
  });

docCommand
  .command('list')
  .description('list sources indexed in a doc collection')
  .requiredOption('-t, --topic <topicKey>', 'doc collection scope')
  .action(async (options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('list-docs', { topicKey: requireTopicKey(options.topic) }) });
  });

docCommand
  .command('collections')
  .description('list all doc collections')
  .action(async () => {
    printJson({ ok: true, ...await invokeCliTool('list-doc-collections', {}) });
  });

docCommand
  .command('delete <topicKey>')
  .description('delete a doc collection and all its chunks')
  .action(async (topicKey: string) => {
    printJson({ ok: true, ...await invokeCliTool('delete-docs', { topicKey }) });
  });

docCommand
  .command('delete-source')
  .description('delete one source from a doc collection')
  .requiredOption('-t, --topic <topicKey>', 'doc collection scope')
  .requiredOption('-s, --source <path>', 'source path to delete')
  .action(async (options: MemoryCommandOptions) => {
    printJson({ ok: true, ...await invokeCliTool('delete-doc-source', { topicKey: requireTopicKey(options.topic), source: options.source as string }) });
  });

docCommand
  .command('index-content')
  .description('index raw text/HTML content into a doc collection (for MCP Chrome extracted content)')
  .requiredOption('-t, --topic <topicKey>', 'doc collection scope')
  .option('-s, --source <url>', 'source URL/identifier for provenance')
  .option('--title <text>', 'document title')
  .option('--format <type>', 'content format: text or html', 'text')
  .option('--replace', 're-index even when content hash matches')
  .option('--stdin', 'read content from stdin')
  .action(async (options: MemoryCommandOptions) => {
    const content = await resolveContent(undefined, true);
    printJson({ ok: true, ...await invokeCliTool('index-doc-content', { topicKey: requireTopicKey(options.topic), content, source: options.source, title: options.title, format: options.format as 'text' | 'html', replace: options.replace }) });
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  if (error instanceof CommanderError && error.code === 'commander.helpDisplayed') {
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (codeCommandUsesTextErrors) {
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
    return;
  }
  const code = error instanceof CommanderError
    ? undefined
    : typeof error === 'object' && error && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;
  const details = typeof error === 'object' && error && 'details' in error && (error as { details?: unknown }).details && typeof (error as { details?: unknown }).details === 'object'
    ? (error as { details: Record<string, unknown> }).details
    : undefined;
  process.stderr.write(`${JSON.stringify({ ok: false, error: code ?? message, ...(details ?? {}) }, null, 2)}\n`);
  process.exitCode = 1;
});

function parseCsv(value?: string) {
  if (!value) {
    return undefined;
  }
  const items = value.split(',').map((item) => item.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseJsonObject(value: string, label: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${label}: ${message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function parseNumber(value: string) {
  const parsed = Number(value);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid number: ${value}`);
  }
  return parsed;
}

function parseInteger(value: string) {
  const parsed = parseInt(value, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid integer: ${value}`);
  }
  return parsed;
}

function parsePort(value: string) {
  if (!/^\d+$/.test(value)) throw new Error(`Invalid port: ${value}`);
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) throw new Error(`Invalid port: ${value}`);
  return parsed;
}

function printJson(payload: unknown) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

async function resolveContent(content: string | undefined, useStdin = false) {
  const inlineContent = content?.trim();
  if (inlineContent) {
    return inlineContent;
  }
  if (!useStdin) {
    throw new Error('content is required');
  }
  const stdinContent = (await readFromStdin()).trim();
  if (!stdinContent) {
    throw new Error('stdin content is empty');
  }
  return stdinContent;
}

async function resolveJsonInput(input: string | undefined, options: MemoryCommandOptions, fallback = '') {
  if (options.file) {
    return fs.readFileSync(options.file, 'utf-8');
  }
  const inlineInput = input?.trim();
  if (inlineInput) {
    return inlineInput;
  }
  if (options.stdin) {
    return await readFromStdin();
  }
  return fallback;
}

function readString(payload: Record<string, unknown>, key: string, required = false) {
  const value = payload[key];
  if (value === undefined || value === null) {
    if (required) {
      throw new Error(`${key} is required`);
    }
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(`${key} must be a string`);
  }
  return value;
}

function readNumber(payload: Record<string, unknown>, key: string) {
  const value = payload[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number') {
    throw new Error(`${key} must be a number`);
  }
  return value;
}

function readBoolean(payload: Record<string, unknown>, key: string) {
  const value = payload[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw new Error(`${key} must be a boolean`);
  }
  return value;
}

function readStringArray(payload: Record<string, unknown>, key: string) {
  const value = payload[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`${key} must be an array of strings`);
  }
  return value as string[];
}

const MEMORY_TOOL_HANDLERS: Record<string, (payload: Record<string, unknown>) => Promise<Record<string, unknown>>> = {
  'list-topics': async () => ({ topics: await listTopics() }),
  'delete-topic': async (p) => ({
    topicKey: readString(p, 'topicKey', true),
    deleted: await deleteTopic(readString(p, 'topicKey', true) as string),
  }),
  'store-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return { memory: await storeMemory(topicKey, {
      content: readString(p, 'content', true) as string,
      summary: readString(p, 'summary'),
      memoryType: readString(p, 'memoryType'),
      importance: readNumber(p, 'importance'),
      tags: readStringArray(p, 'tags'),
      people: readStringArray(p, 'people'),
      status: readString(p, 'status'),
      confidence: readNumber(p, 'confidence'),
      sourceConversation: readString(p, 'sourceConversation'),
      source: readString(p, 'source'),
      accessCount: readNumber(p, 'accessCount'),
      decay: readNumber(p, 'decay'),
      version: readNumber(p, 'version'),
    }, { allowLowImportance: readBoolean(p, 'allowLowImportance') }) };
  },
  'list-memories': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return listMemories(topicKey, {
      limit: readNumber(p, 'limit'), offset: readNumber(p, 'offset'),
      memoryTypes: readStringArray(p, 'memoryTypes'), tiers: readStringArray(p, 'tiers'), tags: readStringArray(p, 'tags'),
      people: readStringArray(p, 'people'), status: readStringArray(p, 'status'),
      minImportance: readNumber(p, 'minImportance'), touch: readBoolean(p, 'touch'),
      createdAfter: readString(p, 'createdAfter'), createdBefore: readString(p, 'createdBefore'),
      updatedAfter: readString(p, 'updatedAfter'), updatedBefore: readString(p, 'updatedBefore'),
      mode: readString(p, 'mode') as 'vector' | 'fts' | 'hybrid' | undefined,
    });
  },
  'search-memories': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return searchMemories(topicKey, readString(p, 'query', true) as string, {
      limit: readNumber(p, 'limit'),
      memoryTypes: readStringArray(p, 'memoryTypes'), tiers: readStringArray(p, 'tiers'), tags: readStringArray(p, 'tags'),
      people: readStringArray(p, 'people'), status: readStringArray(p, 'status'),
      minImportance: readNumber(p, 'minImportance'), touch: readBoolean(p, 'touch'),
      createdAfter: readString(p, 'createdAfter'), createdBefore: readString(p, 'createdBefore'),
      updatedAfter: readString(p, 'updatedAfter'), updatedBefore: readString(p, 'updatedBefore'),
      mode: readString(p, 'mode') as 'vector' | 'fts' | 'hybrid' | undefined,
    });
  },
  'retrieve-context': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return retrieveContext(topicKey, readString(p, 'query', true) as string, {
      anchorLimit: readNumber(p, 'anchorLimit'), followupLimit: readNumber(p, 'followupLimit'),
      minImportance: readNumber(p, 'minImportance'), tiers: readStringArray(p, 'tiers'), touch: readBoolean(p, 'touch'),
    });
  },
  'review-memories': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return reviewMemories(topicKey, {
      limit: readNumber(p, 'limit'),
      offset: readNumber(p, 'offset'),
      mode: readString(p, 'mode') as 'default' | 'stale' | undefined,
      reasons: readStringArray(p, 'reasons') as ('never_reviewed' | 'old' | 'low_confidence' | 'high_importance_low_usage')[] | undefined,
      olderThanDays: readNumber(p, 'olderThanDays'),
      minImportance: readNumber(p, 'minImportance'),
      memoryTypes: readStringArray(p, 'memoryTypes'),
      tiers: readStringArray(p, 'tiers'),
      status: readStringArray(p, 'status'),
      includeReviewed: readBoolean(p, 'includeReviewed'),
    });
  },
  'mark-memory-reviewed': async (p) => markMemoryReviewed(
    requireTopicKey(readString(p, 'topicKey', true)),
    readString(p, 'memoryId', true) as string,
  ),
  'get-memory': async (p) => ({
    memory: await getMemory(
      requireTopicKey(readString(p, 'topicKey', true)),
      readString(p, 'id', true) as string,
      readBoolean(p, 'touch') !== false,
    ),
  }),
  'update-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return { memory: await updateMemory(topicKey, readString(p, 'id', true) as string, {
      content: readString(p, 'content'), summary: readString(p, 'summary'),
      memoryType: readString(p, 'memoryType'), importance: readNumber(p, 'importance'),
      tags: readStringArray(p, 'tags'), people: readStringArray(p, 'people'),
      status: readString(p, 'status'), confidence: readNumber(p, 'confidence'),
      sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'),
      accessCount: readNumber(p, 'accessCount'), decay: readNumber(p, 'decay'),
      version: readNumber(p, 'version'),
    }) };
  },
  'supersede-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return await supersedeMemory(topicKey, readString(p, 'oldId', true) as string, {
      content: readString(p, 'content'),
      newId: readString(p, 'newId'),
      memoryType: readString(p, 'memoryType'),
      importance: readNumber(p, 'importance'),
      tags: readStringArray(p, 'tags'),
      people: readStringArray(p, 'people'),
      confidence: readNumber(p, 'confidence'),
      validFrom: readString(p, 'validFrom'),
    });
  },
  'delete-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    const id = readString(p, 'id', true) as string;
    return { id, deleted: await deleteMemory(topicKey, id) };
  },
  'merge-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return { merged: await mergeMemory(topicKey,
      readString(p, 'targetId', true) as string, readString(p, 'sourceId', true) as string, {
        summary: readString(p, 'summary'), memoryType: readString(p, 'memoryType'),
        importance: readNumber(p, 'importance'),
        tags: readStringArray(p, 'tags'), people: readStringArray(p, 'people'),
        status: readString(p, 'status'), confidence: readNumber(p, 'confidence'),
        sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'),
        decay: readNumber(p, 'decay'),
      }) };
  },
  'consolidate-memories': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return consolidateMemories(topicKey, {
      limit: readNumber(p, 'limit'), minSimilarity: readNumber(p, 'minSimilarity'),
      dryRun: readBoolean(p, 'dryRun'), maxMerges: readNumber(p, 'maxMerges'),
    });
  },
  'reflect-topic': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return reflectTopic(topicKey, readNumber(p, 'minImportance'), readBoolean(p, 'save'), readNumber(p, 'limit'));
  },
  'extract-conversation': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return extractConversationMemories(topicKey, readString(p, 'conversation', true) as string, {
      sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'),
      minImportance: readNumber(p, 'minImportance'), limit: readNumber(p, 'limit'),
      skipSimilar: readNumber(p, 'skipSimilar'),
    });
  },
  'capture-conversation': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return captureConversationMemories(topicKey, readString(p, 'conversation', true) as string, {
      memoryType: readString(p, 'memoryType'), importance: readNumber(p, 'importance'),
      tags: readStringArray(p, 'tags'), people: readStringArray(p, 'people'),
      status: readString(p, 'status'), confidence: readNumber(p, 'confidence'),
      sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'),
      minImportance: readNumber(p, 'minImportance'), limit: readNumber(p, 'limit'),
      skipSimilar: readNumber(p, 'skipSimilar'), allowLowImportance: readBoolean(p, 'allowLowImportance'),
    });
  },
  'export-topic': async (p) => exportTopic(requireTopicKey(readString(p, 'topicKey', true))),
  'import-topic': async (p) => importTopic(p as never, {
    topicKey: requireTopicKey(readString(p, 'topicKey', true)),
    mode: readString(p, 'mode') as 'merge' | 'replace' | undefined,
    regenerateIds: readBoolean(p, 'regenerateIds'),
    skipSimilar: readNumber(p, 'skipSimilar'),
  }),
  'migrate-topic-schema': async (p) => migrateTopicSchema(requireTopicKey(readString(p, 'topicKey', true))),
  'reindex-topic': async (p) => reindexTopic(requireTopicKey(readString(p, 'topicKey', true)), {
    mode: readString(p, 'mode') as 'stale' | 'all' | undefined,
    limit: readNumber(p, 'limit'),
    offset: readNumber(p, 'offset'),
  }),
  'prune-memories': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return pruneMemories(topicKey, {
      maxImportance: readNumber(p, 'maxImportance'), maxAgeDays: readNumber(p, 'maxAgeDays'),
      maxAccessCount: readNumber(p, 'maxAccessCount'),
      memoryTypes: readStringArray(p, 'memoryTypes'), excludeMemoryTypes: readStringArray(p, 'excludeMemoryTypes'),
      dryRun: readBoolean(p, 'dryRun'),
    });
  },
  'index-docs': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    const paths = readStringArray(p, 'paths') ?? [];
    if (paths.length === 0) {
      throw new Error('paths must be an array of file paths, directory paths, or http/https URLs');
    }
    return indexDocs(topicKey, paths, { replace: readBoolean(p, 'replace') });
  },
  'index-doc-content': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    const content = readString(p, 'content', true) as string;
    return indexDocContent(topicKey, content, {
      source: readString(p, 'source'),
      title: readString(p, 'title'),
      format: readString(p, 'format') as 'text' | 'html' | undefined,
      replace: readBoolean(p, 'replace'),
    });
  },
  'search-docs': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return searchDocs(topicKey, readString(p, 'query', true) as string, {
      limit: readNumber(p, 'limit'),
      source: readString(p, 'source'),
      siblings: readNumber(p, 'siblings'),
      full: readBoolean(p, 'full'),
    });
  },
  'list-docs': async (p) => listDocs(requireTopicKey(readString(p, 'topicKey', true))),
  'delete-docs': async (p) => deleteDocs(requireTopicKey(readString(p, 'topicKey', true))),
};

async function callMemoryTool(toolName: string, payload: Record<string, unknown>) {
  return invokeSharedTool(toolName, payload) as Promise<Record<string, unknown>>;
}

async function invokeCliTool(toolName: string, payload: Record<string, unknown>) {
  const daemon = await getUsableDaemonMetadata();
  if (daemon) {
    return invokeDaemonTool(daemon, toolName, payload) as Promise<Record<string, unknown>>;
  }
  return callMemoryTool(toolName, payload) as Promise<Record<string, unknown>>;
}

function readFromStdin() {
  return new Promise<string>((resolve, reject) => {
    let result = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => {
      result += chunk;
    });
    process.stdin.on('end', () => {
      resolve(result);
    });
    process.stdin.on('error', reject);
  });
}
