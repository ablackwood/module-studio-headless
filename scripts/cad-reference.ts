import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, rmSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const studioRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pythonScript = join(studioRoot, 'scripts', 'cad', 'analyze.py');
const RESULT_PREFIX = 'MODULE_STUDIO_CAD_RESULT ';
const MAX_SOURCE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
const MAX_PROCESS_OUTPUT_BYTES = 2 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 180_000;
export const CAD_MCP_TIMEOUT_MS = 2 * PROCESS_TIMEOUT_MS + 60_000;
const finite = z.number().finite();
const vector = z.tuple([finite, finite, finite]);
const rgba = z.tuple([finite, finite, finite, finite]);
const bounds = z.object({ min: vector, max: vector, size: vector, center: vector });
const geometryKind = z.enum(['brep', 'mixed', 'tessellated', 'none']);
const count = z.number().int().nonnegative();
const definitionStats = z.object({
  faceCount: count, solidCount: count, edgeCount: count, geometryKind,
  validBRep: z.boolean().nullable(), volumeM3: finite.nullable(), surfaceTypes: z.record(z.string(), count),
});
const feature = z.object({
  faceId: z.string(), orientation: z.string(), surfaceType: z.string(),
  areaM2: finite.nullable(), colorRgba: rgba.nullable(),
  originM: vector.optional(), normal: vector.optional(), axis: vector.optional(),
  radiusM: finite.optional(), referenceRadiusM: finite.optional(), semiAngleRadians: finite.optional(),
  apexM: vector.optional(), majorRadiusM: finite.optional(), minorRadiusM: finite.optional(),
  axialRangeM: z.tuple([finite, finite]).nullable().optional(),
});
const partSchema = z.object({
  id: z.string(), parentId: z.string().nullable(), name: z.string().nullable(),
  sourceLabel: z.string(), definitionLabel: z.string(), kind: z.enum(['assembly', 'part']),
  childIds: z.array(z.string()), transformM: z.array(finite).length(16),
  boundsLocalM: bounds.nullable(), boundsAssemblyM: bounds.nullable(),
  boundsMethod: z.literal('occt-conservative-aabb'),
  colorRgba: rgba.nullable(), colorOrigin: z.enum(['occurrence', 'definition', 'inherited', 'not-provided']),
  definitionId: z.string().nullable(),
});
const definitionSchema = definitionStats.extend({
  id: z.string().regex(/^definition-\d+$/),
  shapeFile: z.string().regex(/^definition-\d+\.brep$/),
  detailsFile: z.string().regex(/^definition-\d+\.json$/),
});
const warningSchema = z.object({ code: z.string(), detail: z.string(), partId: z.string().optional() });
const reportSchema = z.object({
  schemaVersion: z.literal(1), units: z.literal('meter'), boundsMethod: z.literal('occt-conservative-aabb'),
  sourceLengthUnits: z.array(z.string()),
  rootIds: z.array(z.string()), boundsM: bounds.nullable(),
  counts: z.object({ occurrences: count, leafParts: count, assemblies: count, uniquePartDefinitions: count, solids: count, faces: count }),
  parts: z.array(partSchema), definitions: z.array(definitionSchema), warnings: z.array(warningSchema),
});
const detailsSchema = definitionStats.extend({ features: z.array(feature) });
const cachedDetailsSchema = definitionStats.extend({ features: z.array(feature).optional() });
const meshSchema = z.object({
  units: z.literal('meter'), space: z.literal('part'), vertices: z.array(vector),
  triangles: z.array(z.tuple([count, count, count])), triangleFaceIds: z.array(z.string()),
  linearDeflectionMm: finite, angularDeflectionRadians: finite,
}).refine(mesh => mesh.triangles.length === mesh.triangleFaceIds.length, 'Mesh triangle and face-reference counts differ.');
const pythonResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: z.record(z.string(), z.unknown()) }),
  z.object({ ok: z.literal(false), code: z.string(), error: z.string() }),
]);
type Report = z.infer<typeof reportSchema>;
type Part = z.infer<typeof partSchema>;
type Definition = z.infer<typeof definitionSchema>;
type Feature = z.infer<typeof feature>;
type Bounds = z.infer<typeof bounds>;
type Vector = z.infer<typeof vector>;
type DefinitionStats = z.infer<typeof definitionStats>;

export class CadReferenceError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

interface Source {
  filePath: string; format: 'step' | 'jt'; sha256: string; bytes: number;
  conversion: 'none' | 'siemens-jt-to-ap242'; converterPath?: string;
}
interface Analysis {
  directory: string; report: Report; source: Source;
  parts: Map<string, Part>; definitions: Map<string, Definition>;
}
export interface CadSupport {
  python: { executable: string; available: boolean; pythonVersion?: string; ocpVersion?: string; error?: string };
  step: { available: boolean };
  jt: { converterPath: string | null; available: boolean; licenseVerified: false; note: string };
  limits: { maxSourceBytes: number; timeoutSeconds: number; maxMeshTriangles: number };
}
export interface CadSummary {
  analysisId: string; source: Source; units: 'meter'; sourceLengthUnits: string[];
  rootIds: string[]; counts: Report['counts']; boundsM: Bounds | null;
  boundsMethod: 'occt-conservative-aabb';
  warnings: Report['warnings']; omittedWarningCount: number; notes: string[];
  warningCountsByCode: Record<string, number>;
}
export interface CadWarningPage {
  analysisId: string; total: number; offset: number; nextOffset: number | null; warnings: Report['warnings'];
}
export interface CadPartPage {
  analysisId: string; total: number; offset: number; nextOffset: number | null;
  parts: (Part & { geometry: DefinitionStats | null })[];
}
export interface CadPartDetails {
  analysisId: string; part: Part; geometry: DefinitionStats | null;
  featureSpace: 'part'; featureCount: number; featureOffset: number; nextFeatureOffset: number | null;
  features: Feature[]; warnings: Report['warnings'];
}
export interface CadMeshPage {
  analysisId: string; partId: string; units: 'meter'; space: 'part' | 'assembly';
  transformM: number[]; linearDeflectionMm: number; angularDeflectionRadians: number;
  totalTriangles: number; triangleOffset: number; nextTriangleOffset: number | null;
  vertices: Vector[]; triangles: [number, number, number][]; triangleFaceIds: string[];
}
export interface CadReferenceService {
  capabilities(): Promise<CadSupport>;
  analyze(filePath: string): Promise<CadSummary>;
  listWarnings(args: { analysisId: string; offset?: number; limit?: number }): Promise<CadWarningPage>;
  listParts(args: { analysisId: string; parentId?: string; offset?: number; limit?: number }): Promise<CadPartPage>;
  getPart(args: { analysisId: string; partId: string; featureOffset?: number; featureLimit?: number }): Promise<CadPartDetails>;
  getMesh(args: {
    analysisId: string; partId: string; linearDeflectionMm?: number; angularDeflectionRadians?: number;
    triangleOffset?: number; triangleLimit?: number; space?: 'part' | 'assembly';
  }): Promise<CadMeshPage>;
  dispose(): Promise<void>;
}
export type CadCommand = (file: string, args: string[], cwd: string, timeout: number) => Promise<string>;

export function cadReferenceEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const name of ['MODULE_STUDIO_CAD_PYTHON', 'MODULE_STUDIO_JT_CONVERTER', 'ProgramFiles', 'ProgramFiles(x86)',
    'SPLM_LICENSE_SERVER', 'UGS_LICENSE_SERVER', 'LM_LICENSE_FILE']) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  return environment;
}

function hasCode(error: unknown, code: string): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === code;
}

async function requireExecutable(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new CadReferenceError('CAD_INVALID_SETUP', 'Configure CAD executables with absolute filesystem paths.');
  const entry = await stat(path);
  if (!entry.isFile()) throw new CadReferenceError('CAD_INVALID_SETUP', `Not an executable file: ${path}`);
  return path;
}

export async function findJtConverter(): Promise<string | null> {
  const configured = process.env.MODULE_STUDIO_JT_CONVERTER?.trim();
  if (configured) return requireExecutable(configured);
  if (process.platform !== 'win32') return null;
  const bases = [...new Set([process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    .filter((value): value is string => typeof value === 'string' && value.length > 0))];
  for (const base of bases) {
    const siemens = join(base, 'Siemens');
    let entries;
    try { entries = await readdir(siemens, { withFileTypes: true }); }
    catch (error) { if (hasCode(error, 'ENOENT')) continue; throw error; }
    const versions = entries.filter(entry => entry.isDirectory() && /^Vis\d+$/i.test(entry.name))
      .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
    for (const version of versions) {
      const candidate = join(siemens, version.name, 'JT_STEP', 'Program', 'jt_step.exe');
      try { return await requireExecutable(candidate); }
      catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
    }
  }
  return null;
}

const jtConfig = `version "EAITranslator" 1.0.0 "EAITranslator"
EAITranslator { OutputDirectory = "./" pmiOption = "NONE" }
Filter {}
Metadata {}
stepConfig {
  TranslateSolids = true
  TranslateCurves = true
  TranslateSurfaces = true
  TranslateFacets = true
  TranslatePoints = true
  TranslateConvergentBodyAs = "SplitPreciseAndTessellated"
  TessellatePreciseGeometry = false
  UserDefinedAttributes = true
  STEPFileType = "AP242"
  STEPFileCompression = false
  WriteStringsAsUnicode = true
  LogReporting = "error"
  LogFileName = "cad_file"
  ConsoleReporting = "error"
  ProductExcellenceProgram = false
  DigitalProductExperience = false
}
`;

async function readJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  if ((await stat(path)).size > MAX_ARTIFACT_BYTES) {
    throw new CadReferenceError('CAD_ARTIFACT_LIMIT', 'CAD reference artifact exceeds 128 MiB. Analyze a smaller assembly or request coarser tessellation.');
  }
  return schema.parse(JSON.parse(await readFile(path, 'utf8')) as unknown);
}

function stats(definition: Definition): DefinitionStats {
  return definitionStats.parse(definition);
}

function resultLine(output: string): string | undefined {
  return output.split(/\r?\n/).reverse().find(line => line.startsWith(RESULT_PREFIX));
}

function pageRange(offset: number, limit: number, total: number, maxLimit: number): void {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > total ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > maxLimit) {
    throw new CadReferenceError('CAD_INVALID_PAGE', `Offset must be 0 to ${total}; limit must be 1 to ${maxLimit}.`);
  }
}

export class LocalCadReferences implements CadReferenceService {
  private readonly analyses = new Map<string, Analysis>();
  private readonly abort = new AbortController();
  private queue: Promise<void> = Promise.resolve();
  private directory = '';
  private closed = false;
  private closing: Promise<void> | null = null;
  private commandDiagnostics = '';
  private readonly python = process.env.MODULE_STUDIO_CAD_PYTHON?.trim() || 'python';
  private readonly execute?: CadCommand;
  private readonly exitCleanup = () => {
    this.abort.abort();
    if (this.directory) {
      try { rmSync(this.directory, { recursive: true }); }
      catch (error) { if (!hasCode(error, 'ENOENT')) console.error('Unable to remove temporary CAD references:', error); }
    }
  };

  constructor(options: { execute?: CadCommand } = {}) {
    this.execute = options.execute;
    process.once('exit', this.exitCleanup);
  }

  private async command(file: string, args: string[], cwd: string, timeout = PROCESS_TIMEOUT_MS): Promise<string> {
    this.commandDiagnostics = '';
    if (this.execute) return this.execute(file, args, cwd, timeout);
    return new Promise<string>((done, fail) => {
      const child = spawn(file, args, { cwd, windowsHide: true, shell: false, signal: this.abort.signal });
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      let bytes = 0, failure: Error | undefined;
      const timer = setTimeout(() => {
        failure = new CadReferenceError('CAD_TIMEOUT', `CAD processing exceeded ${timeout / 1000} seconds.`);
        child.kill();
      }, timeout);
      const collect = (target: Buffer[], chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_PROCESS_OUTPUT_BYTES) {
          failure = new CadReferenceError('CAD_DIAGNOSTIC_LIMIT', 'CAD processor output exceeded 2 MiB.');
          child.kill();
        } else target.push(chunk);
      };
      child.stdout.on('data', (chunk: Buffer) => collect(stdout, chunk));
      child.stderr.on('data', (chunk: Buffer) => collect(stderr, chunk));
      child.once('error', error => {
        failure = hasCode(error, 'ENOENT')
          ? new CadReferenceError('CAD_EXECUTABLE_MISSING', `CAD executable was not found: ${file}. Configure MODULE_STUDIO_CAD_PYTHON or MODULE_STUDIO_JT_CONVERTER.`)
          : error;
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (failure) { fail(failure); return; }
        const output = Buffer.concat(stdout).toString('utf8');
        const diagnostic = Buffer.concat(stderr).toString('utf8');
        this.commandDiagnostics = diagnostic;
        const line = resultLine(output);
        if (line) {
          try {
            const result = pythonResult.parse(JSON.parse(line.slice(RESULT_PREFIX.length)) as unknown);
            if (!result.ok) { fail(new CadReferenceError(result.code, result.error)); return; }
          } catch (error) { fail(error); return; }
        }
        if (code !== 0) {
          fail(new CadReferenceError('CAD_PROCESS_FAILED', `${file} exited with code ${code}: ${(diagnostic || output).slice(-8000)}`));
        } else {
          if (diagnostic.trim()) console.warn('CAD processor diagnostics:', diagnostic);
          done(output);
        }
      });
    });
  }

  private async pythonCommand(args: string[], cwd = studioRoot, timeout = PROCESS_TIMEOUT_MS) {
    const output = await this.command(this.python, [pythonScript, ...args], cwd, timeout);
    const line = resultLine(output);
    if (!line) throw new CadReferenceError('CAD_PROCESS_PROTOCOL', 'The CAD processor returned no structured result.');
    const result = pythonResult.parse(JSON.parse(line.slice(RESULT_PREFIX.length)) as unknown);
    if (!result.ok) throw new CadReferenceError(result.code, result.error);
    return result.result;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.then(() => {
      if (this.closed) throw new CadReferenceError('CAD_SESSION_CLOSED', 'This CAD reference session has closed.');
      return operation();
    });
    this.queue = task.then(() => {}, () => {});
    return task;
  }

  capabilities(): Promise<CadSupport> {
    return this.enqueue(async () => {
      let python: CadSupport['python'];
      try {
        const support = z.object({ pythonVersion: z.string(), ocpVersion: z.string() })
          .parse(await this.pythonCommand(['support'], studioRoot, 20_000));
        python = { executable: this.python, available: true, ...support };
      } catch (error) {
        if (!(error instanceof CadReferenceError) ||
            !['CAD_EXECUTABLE_MISSING', 'CAD_DEPENDENCY_MISSING'].includes(error.code)) throw error;
        python = { executable: this.python, available: false, error: error.message };
      }
      const converterPath = await findJtConverter();
      return {
        python, step: { available: python.available },
        jt: {
          converterPath, available: python.available && converterPath !== null, licenseVerified: false,
          note: 'JT requires the installed Siemens translator and its valid license. Availability does not verify a license or guarantee that a file contains precise BRep geometry.',
        },
        limits: { maxSourceBytes: MAX_SOURCE_BYTES, timeoutSeconds: PROCESS_TIMEOUT_MS / 1000, maxMeshTriangles: 500_000 },
      };
    });
  }

  analyze(filePath: string): Promise<CadSummary> {
    return this.enqueue(async () => {
      if (!isAbsolute(filePath) || filePath.startsWith('\\\\')) {
        throw new CadReferenceError('CAD_INVALID_PATH', 'Choose an absolute local CAD file path, not a URL or network share.');
      }
      const sourcePath = await realpath(filePath);
      const extension = extname(sourcePath).toLowerCase();
      if (!['.step', '.stp', '.jt'].includes(extension)) {
        throw new CadReferenceError('CAD_UNSUPPORTED_FORMAT', 'CAD reference analysis supports .step, .stp and .jt only.');
      }
      const before = await stat(sourcePath);
      if (!before.isFile() || before.size < 1 || before.size > MAX_SOURCE_BYTES) {
        throw new CadReferenceError('CAD_FILE_LIMIT',
          `Choose a nonempty regular CAD file no larger than ${MAX_SOURCE_BYTES / (1024 * 1024)} MiB.`);
      }
      if (!this.directory) this.directory = await mkdtemp(join(tmpdir(), 'module-studio-cad-'));
      const analysisId = randomUUID();
      const directory = join(this.directory, analysisId);
      await mkdir(directory);
      try {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(sourcePath)) hash.update(chunk);
        const source: Source = {
          filePath: sourcePath, format: extension === '.jt' ? 'jt' : 'step',
          sha256: hash.digest('hex'), bytes: before.size, conversion: 'none',
        };
        let stepPath = sourcePath;
        let translationWarnings: Report['warnings'] = [];
        if (source.format === 'jt') {
          const converter = await findJtConverter();
          if (!converter) throw new CadReferenceError('CAD_JT_CONVERTER_MISSING',
            'JT analysis requires a licensed Siemens JT/STEP translator. Set MODULE_STUDIO_JT_CONVERTER to jt_step.exe, or export a self-contained STEP file. TCVis screenshot automation has not been enabled.');
          const configPath = join(directory, 'jt-to-ap242.config');
          await writeFile(configPath, jtConfig, { flag: 'wx' });
          stepPath = join(directory, 'translated.stp');
          const diagnostic = await this.command(converter, ['-z', configPath, '-o', stepPath, sourcePath], directory);
          const translationLog = [diagnostic, this.commandDiagnostics].filter(Boolean).join('\n');
          await writeFile(join(directory, 'translation.txt'), translationLog);
          if (/^\s*ERROR\s*:/im.test(translationLog)) {
            throw new CadReferenceError('CAD_JT_TRANSLATION_FAILED', translationLog.slice(-8000));
          }
          translationWarnings = translationLog.split(/\r?\n/).filter(line => /^\s*WARN(?:ING)?\s*:/i.test(line))
            .map(detail => ({ code: 'JT_TRANSLATION_WARNING', detail }));
          if (!(await stat(stepPath)).size) throw new CadReferenceError('CAD_JT_TRANSLATION_FAILED', 'The Siemens translator produced an empty STEP file.');
          source.conversion = 'siemens-jt-to-ap242';
          source.converterPath = converter;
        }
        await this.pythonCommand(['analyze', '--input', stepPath, '--output', directory], directory);
        const report = await readJson(join(directory, 'analysis.json'), reportSchema);
        report.warnings.unshift(...translationWarnings);
        const warningCountsByCode: Record<string, number> = {};
        for (const warning of report.warnings) warningCountsByCode[warning.code] = (warningCountsByCode[warning.code] ?? 0) + 1;
        const after = await stat(sourcePath);
        if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
          throw new CadReferenceError('CAD_SOURCE_CHANGED', 'The CAD file changed while it was being analyzed. Request a fresh analysis.');
        }
        this.analyses.set(analysisId, {
          directory, report, source,
          parts: new Map(report.parts.map(part => [part.id, part])),
          definitions: new Map(report.definitions.map(definition => [definition.id, definition])),
        });
        return {
          analysisId, source, units: report.units, sourceLengthUnits: report.sourceLengthUnits,
          rootIds: report.rootIds, boundsM: report.boundsM, counts: report.counts,
          boundsMethod: report.boundsMethod,
          warnings: report.warnings.slice(0, 50), omittedWarningCount: Math.max(0, report.warnings.length - 50),
          warningCountsByCode,
          notes: [
            'Reference analysis only: the live editor, its revision, and source CAD file have not been changed.',
            'All lengths and placements are normalized to meters. Source axes are preserved; up/front axes are not inferred.',
            'transformM is row-major and maps part-local meter coordinates into the assembly meter coordinates.',
            'Inventory bounds are conservative OCCT axis-aligned boxes, not exact trimmed-surface extrema. Inspect surface parameters and tessellation for detailed reconstruction.',
            'Part occurrences and solid bodies are different counts; a leaf occurrence can contain multiple solids.',
            'BRep surfaces and tessellation are geometric references, not recovered feature history, electrical pin identities, or manufacturing validation.',
            'geometryKind describes the parsed representation, not the original JT precision or CAD authoring fidelity.',
            'BRep validity, face areas and solid volumes are not evaluated; null properties mean not measured, not zero.',
            'Use list_cad_parts, get_cad_part, get_cad_mesh and list_cad_warnings for bounded references. Cache IDs last only for this MCP session.',
          ],
        };
      } catch (error) {
        await rm(directory, { recursive: true }).catch(cleanupError =>
          console.error('Unable to remove a failed CAD reference analysis:', cleanupError));
        throw error;
      }
    });
  }

  private analysis(id: string): Analysis {
    const analysis = this.analyses.get(id);
    if (!analysis) throw new CadReferenceError('CAD_UNKNOWN_ANALYSIS', 'The analysis ID is unknown or expired. Call analyze_cad in this session.');
    return analysis;
  }

  private part(analysis: Analysis, id: string): Part {
    const part = analysis.parts.get(id);
    if (!part) throw new CadReferenceError('CAD_UNKNOWN_PART', `No CAD occurrence has ID ${id}.`);
    return part;
  }

  private definition(analysis: Analysis, part: Part): Definition | null {
    if (!part.definitionId) return null;
    const definition = analysis.definitions.get(part.definitionId);
    if (!definition) throw new CadReferenceError('CAD_CACHE_INVALID', 'The CAD part definition is missing from its analysis.');
    return definition;
  }

  listWarnings(args: Parameters<CadReferenceService['listWarnings']>[0]): Promise<CadWarningPage> {
    return this.enqueue(async () => {
      const warnings = this.analysis(args.analysisId).report.warnings;
      const offset = args.offset ?? 0, limit = args.limit ?? 30;
      pageRange(offset, limit, warnings.length, 100);
      return {
        analysisId: args.analysisId, total: warnings.length, offset,
        nextOffset: offset + limit < warnings.length ? offset + limit : null,
        warnings: warnings.slice(offset, offset + limit),
      };
    });
  }

  listParts(args: Parameters<CadReferenceService['listParts']>[0]): Promise<CadPartPage> {
    return this.enqueue(async () => {
      const analysis = this.analysis(args.analysisId);
      if (args.parentId) this.part(analysis, args.parentId);
      const parts = args.parentId ? analysis.report.parts.filter(part => part.parentId === args.parentId) : analysis.report.parts;
      const offset = args.offset ?? 0, limit = args.limit ?? 30;
      pageRange(offset, limit, parts.length, 100);
      return {
        analysisId: args.analysisId, total: parts.length, offset,
        nextOffset: offset + limit < parts.length ? offset + limit : null,
        parts: parts.slice(offset, offset + limit).map(part => {
          const definition = this.definition(analysis, part);
          return { ...part, geometry: definition ? stats(definition) : null };
        }),
      };
    });
  }

  getPart(args: Parameters<CadReferenceService['getPart']>[0]): Promise<CadPartDetails> {
    return this.enqueue(async () => {
      const analysis = this.analysis(args.analysisId), part = this.part(analysis, args.partId);
      const definition = this.definition(analysis, part);
      let details: z.infer<typeof detailsSchema> | null = null;
      if (definition) {
        const detailsPath = join(analysis.directory, definition.detailsFile);
        const cached = await readJson(detailsPath, cachedDetailsSchema);
        if (!cached.features) {
          await this.pythonCommand(['details', '--input', join(analysis.directory, definition.shapeFile), '--output', detailsPath],
            analysis.directory);
        }
        details = await readJson(detailsPath, detailsSchema);
      }
      const offset = args.featureOffset ?? 0, limit = args.featureLimit ?? 30;
      const total = details?.features.length ?? 0;
      pageRange(offset, limit, total, 100);
      return {
        analysisId: args.analysisId, part, geometry: definition ? stats(definition) : null,
        featureSpace: 'part', featureCount: total, featureOffset: offset,
        nextFeatureOffset: offset + limit < total ? offset + limit : null,
        features: details?.features.slice(offset, offset + limit) ?? [],
        warnings: analysis.report.warnings.filter(warning => warning.partId === part.id),
      };
    });
  }

  getMesh(args: Parameters<CadReferenceService['getMesh']>[0]): Promise<CadMeshPage> {
    return this.enqueue(async () => {
      const analysis = this.analysis(args.analysisId), part = this.part(analysis, args.partId);
      const definition = this.definition(analysis, part);
      if (!definition) throw new CadReferenceError('CAD_SELECT_LEAF_PART', 'Choose a leaf part from list_cad_parts, not an assembly, to request geometry.');
      const linear = args.linearDeflectionMm ?? 0.5, angular = args.angularDeflectionRadians ?? 0.35;
      if (!Number.isFinite(linear) || linear < 0.01 || linear > 100 ||
          !Number.isFinite(angular) || angular < 0.05 || angular > 1.5) {
        throw new CadReferenceError('CAD_INVALID_TESSELLATION', 'Linear deflection must be 0.01-100 mm; angular deflection must be 0.05-1.5 radians.');
      }
      const meshPath = join(analysis.directory, `mesh-${definition.id}-${linear}-${angular}.json`);
      try { await stat(meshPath); }
      catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
        await this.pythonCommand([
          'mesh', '--input', join(analysis.directory, definition.shapeFile), '--output', meshPath,
          '--linear-deflection-mm', String(linear), '--angular-deflection-radians', String(angular),
        ], analysis.directory);
      }
      const mesh = await readJson(meshPath, meshSchema);
      const offset = args.triangleOffset ?? 0, limit = args.triangleLimit ?? 128;
      pageRange(offset, limit, mesh.triangles.length, 512);
      const space = args.space ?? 'part';
      const m = part.transformM;
      const determinant = m[0] * (m[5] * m[10] - m[6] * m[9]) -
        m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
      const reflected = space === 'assembly' && determinant < 0;
      const vertexIds = new Map<number, number>(), vertices: Vector[] = [];
      const vertexIndex = (id: number): number => {
        const existing = vertexIds.get(id);
        if (existing !== undefined) return existing;
        const point = mesh.vertices[id];
        if (!point) throw new CadReferenceError('CAD_CACHE_INVALID', 'A CAD triangle references a missing vertex.');
        const index = vertices.length;
        vertices.push(space === 'assembly' ? [
          m[0] * point[0] + m[1] * point[1] + m[2] * point[2] + m[3],
          m[4] * point[0] + m[5] * point[1] + m[6] * point[2] + m[7],
          m[8] * point[0] + m[9] * point[1] + m[10] * point[2] + m[11],
        ] : point);
        vertexIds.set(id, index);
        return index;
      };
      const triangles = mesh.triangles.slice(offset, offset + limit).map(([a, b, c]): [number, number, number] => {
        const indices: [number, number, number] = [vertexIndex(a), vertexIndex(b), vertexIndex(c)];
        return reflected ? [indices[0], indices[2], indices[1]] : indices;
      });
      return {
        analysisId: args.analysisId, partId: part.id, units: 'meter', space, transformM: part.transformM,
        linearDeflectionMm: linear, angularDeflectionRadians: angular, totalTriangles: mesh.triangles.length,
        triangleOffset: offset, nextTriangleOffset: offset + limit < mesh.triangles.length ? offset + limit : null,
        vertices, triangles, triangleFaceIds: mesh.triangleFaceIds.slice(offset, offset + limit),
      };
    });
  }

  dispose(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.abort.abort();
    this.closing = this.cleanup();
    return this.closing;
  }

  private async cleanup(): Promise<void> {
    await this.queue;
    process.off('exit', this.exitCleanup);
    this.analyses.clear();
    if (this.directory) {
      await rm(this.directory, { recursive: true });
      this.directory = '';
    }
  }
}
