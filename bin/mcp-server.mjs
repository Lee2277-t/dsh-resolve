#!/usr/bin/env node
// Universal zero-dependency stdio MCP server for resolve (dsh-resolve).
// Wraps existing pure-Node modules in ./src/ so any MCP host can author DaVinci Resolve
// FCPXML timelines, render previews, and drive Resolve Studio or the free-edition bridge.

import path from 'node:path'
import { existsSync } from 'node:fs'
import { buildEdit } from '../src/build.mjs'
import { detect, getBridge, resetBridge } from '../src/resolve.mjs'
import { renderPreview } from '../src/preview.mjs'
import { enqueue, waitForResult, readState, queueDepth, clickHint, scriptsDir, BRIDGE_FILENAME } from '../src/inapp.mjs'
import { HELP, SPEC_TOPIC } from '../src/help.mjs'

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const SERVER_INFO = { name: 'resolve', version: '0.3.0' }
const MAX_FRAME_BYTES = 8 * 1024 * 1024

const options = {
  resolveExe: process.env.RESOLVE_EXE || undefined,
  pythonPath: process.env.DSH_RESOLVE_PYTHON || process.env.PYTHON || undefined,
}

const json = (v) => JSON.stringify(v, null, 2)
const fail = (err, extra = {}) => json({ ok: false, error: err?.message ?? String(err), ...extra })

const TOOL_LIST = [
  {
    name: 'resolve_doctor',
    description: 'Inspect the local DaVinci Resolve install and report whether the "api" (Studio) or "file" (free edition FCPXML) backend works.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'resolve_help',
    description: 'Return the edit-spec reference for resolve_build (field names, units, title styles, transitions, and limits).',
    inputSchema: {
      type: 'object',
      properties: { topic: { type: 'string', description: 'Optional: spec | limits' } },
    },
  },
  {
    name: 'resolve_build',
    description: 'Build a DaVinci Resolve-importable .fcpxml timeline plus rendered title PNGs and manifest from a declarative edit spec.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'object', description: 'Declarative edit spec (see resolve_help).' },
        name: { type: 'string', description: 'Timeline name; overrides spec.name.' },
        outputDir: { type: 'string', description: 'Output directory (defaults to ./resolve-edits).' },
        fps: { type: 'number', description: 'Timeline fps; overrides spec.fps (default 25).' },
        apply: { type: 'boolean', description: 'Studio api backend only: import directly into running Resolve.' },
      },
      required: ['spec'],
    },
  },
  {
    name: 'resolve_preview',
    description: 'Render frames and a contact sheet of a built edit without opening Resolve.',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'The outputDir passed to resolve_build (holds manifest.json).' },
        frames: { type: 'array', items: { type: 'number' }, description: 'Explicit frame numbers to render.' },
        count: { type: 'number', description: 'Number of representative frames to pick (default 4).' },
        columns: { type: 'number', description: 'Contact sheet columns (default 2).' },
        outputDir: { type: 'string', description: 'Preview output folder (defaults to <dir>/preview).' },
      },
    },
  },
  {
    name: 'resolve_import',
    description: 'Import an existing .fcpxml/.drt/.otio timeline into the running Resolve Studio project.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to timeline file.' },
        timelineName: { type: 'string', description: 'Optional timeline name.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'resolve_state',
    description: 'Read live state of the running Resolve Studio project and current timeline.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'resolve_frame',
    description: 'Export one frame of the current Resolve Studio timeline as a PNG.',
    inputSchema: {
      type: 'object',
      properties: {
        offset: { type: 'number', description: 'Frame offset from timeline start (default 0).' },
        path: { type: 'string', description: 'Output PNG path.' },
        maxDimension: { type: 'number', description: 'Cap longer edge in pixels (0 = full size).' },
      },
    },
  },
  {
    name: 'resolve_render',
    description: 'Render the current Resolve Studio timeline to targetDir and return the job id.',
    inputSchema: {
      type: 'object',
      properties: {
        targetDir: { type: 'string', description: 'Output folder.' },
        customName: { type: 'string', description: 'Optional output base name.' },
        wait: { type: 'boolean', description: 'Wait until render completes (default false).' },
      },
    },
  },
  {
    name: 'resolve_py',
    description: 'Execute Python against the live Resolve Studio API.',
    inputSchema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'Python code.' } },
      required: ['code'],
    },
  },
  {
    name: 'resolve_live',
    description: 'Queue one operation for the free-edition in-app bridge running inside Resolve.',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['status', 'import_fcpxml', 'timeline', 'export_frame', 'render', 'py'] },
        args: { type: 'object', description: 'Operation arguments.' },
        waitMs: { type: 'number', description: 'Wait timeout in ms (default 12000).' },
      },
      required: ['op'],
    },
  },
  {
    name: 'resolve_live_status',
    description: 'Report whether the free-edition in-app bridge script is installed and alive.',
    inputSchema: { type: 'object', properties: {} },
  },
]

const TOOL_NAMES = new Set(TOOL_LIST.map((t) => t.name))

async function execTool(name, args = {}) {
  if (name === 'resolve_help') return SPEC_TOPIC[args.topic] ?? HELP
  if (name === 'resolve_doctor') {
    try { return json({ ok: true, ...(await detect(options)) }) } catch (e) { return fail(e) }
  }
  if (name === 'resolve_build') {
    try {
      if (!args.spec || typeof args.spec !== 'object') return json({ ok: false, error: 'spec must be an object. Call resolve_help for the shape.' })
      const info = await detect(options)
      const spec = { ...args.spec }
      if (args.name) spec.name = args.name
      if (args.fps) spec.fps = args.fps
      const outputDir = args.outputDir ?? path.join(process.cwd(), 'resolve-edits')
      const manifest = await buildEdit(spec, { outputDir, pythonPath: options.pythonPath, baseDir: outputDir, backend: info.backend })
      if (args.apply && info.backend === 'api') {
        try {
          const bridge = await getBridge(options)
          manifest.imported = await bridge.request('import_fcpxml', { path: manifest.timelinePath, timelineName: manifest.name })
          manifest.backend = 'api'
        } catch (err) {
          manifest.importError = err.message
        }
      }
      return json(manifest)
    } catch (e) {
      return fail(e, { hint: 'Check file paths and durations. Call resolve_help for the spec reference.' })
    }
  }
  if (name === 'resolve_preview') {
    try {
      const dir = args.dir ?? path.join(process.cwd(), 'resolve-edits')
      return json(await renderPreview({ dir, frames: args.frames, count: args.count, columns: args.columns, outDir: args.outputDir, pythonPath: options.pythonPath }))
    } catch (e) {
      return fail(e, { hint: 'Run resolve_build first, or pass dir=<its outputDir>.' })
    }
  }
  if (name === 'resolve_import') {
    try {
      const bridge = await getBridge(options)
      return json({ ok: true, ...(await bridge.request('import_fcpxml', args)) })
    } catch (e) { return fail(e) }
  }
  if (name === 'resolve_state') {
    try {
      const bridge = await getBridge(options)
      const status = await bridge.request('status', {})
      let timeline = null
      try { timeline = await bridge.request('timeline', {}) } catch { timeline = null }
      return json({ ok: true, status, timeline })
    } catch (e) { return fail(e) }
  }
  if (name === 'resolve_frame') {
    try {
      const bridge = await getBridge(options)
      const offset = Math.max(0, Math.round(Number(args.offset ?? 0)))
      const out = args.path ?? path.join(process.cwd(), 'resolve-frames', `frame-${offset}.png`)
      return json({ ok: true, ...(await bridge.request('export_frame', { offset, path: out, maxDimension: args.maxDimension ?? 0 })) })
    } catch (e) { return fail(e) }
  }
  if (name === 'resolve_render') {
    try {
      const bridge = await getBridge(options)
      const targetDir = args.targetDir ?? path.join(process.cwd(), 'resolve-renders')
      const started = await bridge.request('render', { targetDir, customName: args.customName })
      if (!args.wait) return json({ ok: true, ...started })
      const deadline = Date.now() + 9 * 60_000
      let status = null
      while (Date.now() < deadline) {
        status = await bridge.request('render_status', { jobId: started.jobId })
        const job = status?.job?.JobStatus ?? status?.job?.status
        if (job && /complete|failed|cancelled/i.test(String(job))) break
        await new Promise((r) => setTimeout(r, 1500))
      }
      return json({ ok: true, ...started, status })
    } catch (e) { return fail(e) }
  }
  if (name === 'resolve_py') {
    try {
      const bridge = await getBridge(options)
      return json({ ok: true, ...(await bridge.request('py', { code: args.code }, 120_000)) })
    } catch (e) { return fail(e) }
  }
  if (name === 'resolve_live') {
    try {
      const installed = existsSync(path.join(scriptsDir(), BRIDGE_FILENAME))
      const { id, resultPath } = await enqueue(args.op, args.args ?? {})
      const result = await waitForResult(resultPath, Math.max(2_000, Number(args.waitMs ?? 12_000)))
      if (!result) return json({ ok: false, queued: id, error: 'In-app bridge did not respond.', hint: installed ? clickHint() : 'Bridge script not installed yet.', state: await readState() })
      return json({ ok: result.ok !== false, queued: id, ...result })
    } catch (e) { return fail(e) }
  }
  const scriptPath = path.join(scriptsDir(), BRIDGE_FILENAME)
  const installed = existsSync(scriptPath)
  const state = await readState()
  const ageMs = state?.time ? Date.now() - new Date(state.time.replace(' ', 'T')).getTime() : null
  return json({
    ok: true,
    installed,
    scriptPath: installed ? scriptPath : null,
    pendingJobs: await queueDepth(),
    lastRun: state?.time ?? null,
    lastRunAgeSeconds: ageMs === null ? null : Math.round(ageMs / 1000),
    bridgeReport: state,
  })
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null
  if (method === 'initialize') {
    const pv = PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0]
    return { jsonrpc: '2.0', id, result: { protocolVersion: pv, capabilities: { tools: {} }, serverInfo: SERVER_INFO } }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOL_LIST } }
  if (method === 'tools/call') {
    if (!TOOL_NAMES.has(params?.name)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${String(params?.name ?? '')}` } }
    }
    try {
      const text = await execTool(params.name, params?.arguments ?? {})
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false } }
    } catch (err) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true } }
    }
  }
  if (id === undefined) return null
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${String(method ?? '')}` } }
}

function writeFrame(obj, mode) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8')
  if (mode === 'content-length') {
    process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`)
    process.stdout.write(payload)
  } else {
    process.stdout.write(payload)
    process.stdout.write('\n')
  }
}

let buf = Buffer.alloc(0)
let mode = null
let queue = Promise.resolve()
const enqueueMsg = (raw, m) => {
  queue = queue.then(async () => {
    let msg
    try { msg = JSON.parse(raw) } catch { writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, m); return }
    const resp = await handle(msg)
    if (resp) writeFrame(resp, m)
  }).catch(() => {})
}
function drain() {
  while (buf.length > 0) {
    if (buf.length > MAX_FRAME_BYTES) { buf = Buffer.alloc(0); return }
    if (/^Content-Length:/i.test(buf.subarray(0, Math.min(32, buf.length)).toString('ascii'))) {
      const sep = buf.indexOf('\r\n\r\n')
      const lf = sep < 0 ? buf.indexOf('\n\n') : -1
      const end = sep >= 0 ? sep : lf
      const dl = sep >= 0 ? 4 : 2
      if (end < 0) return
      const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, end).toString('ascii'))
      if (!m) { buf = buf.subarray(end + dl); continue }
      const len = Number(m[1])
      if (buf.length < end + dl + len) return
      const body = buf.subarray(end + dl, end + dl + len).toString('utf8')
      buf = buf.subarray(end + dl + len)
      mode = 'content-length'
      enqueueMsg(body, mode)
      continue
    }
    const nl = buf.indexOf('\n')
    if (nl < 0) return
    const line = buf.subarray(0, nl).toString('utf8').trim()
    buf = buf.subarray(nl + 1)
    if (!line) continue
    mode = mode ?? 'ndjson'
    enqueueMsg(line, mode)
  }
}
process.stdin.on('data', (c) => { buf = Buffer.concat([buf, c]); drain() })
process.stdin.on('end', () => {
  try { resetBridge() } catch {}
  const rest = buf.toString('utf8').trim()
  if (rest && !/^Content-Length:/i.test(rest)) enqueueMsg(rest, mode ?? 'ndjson')
})
