import { createFindToolDefinition, defineTool } from "@earendil-works/pi-coding-agent";
import { access, glob } from "node:fs/promises";

type EnumeratePaths = (
  pattern: string,
  options: { cwd: string; exclude: (path: string) => boolean },
) => AsyncIterable<string>;

interface FindTrace {
  directory?: string;
  firstMatchAt?: number;
  deadline?: number;
  budgetReached?: boolean;
}

const budgetReached = Symbol("find time budget reached");

/** Keep Pi's find syntax and result limits while passing its per-call signal to traversal. */
export function createLocalFindTool(cwd: string, enumerate: EnumeratePaths = glob, now = () => performance.now()) {
  const create = (signal?: AbortSignal, trace?: FindTrace) => createFindToolDefinition(cwd, {
    operations: {
      async exists(path) {
        if (trace !== undefined) trace.directory = path;
        return access(path).then(() => true, () => false);
      },
      async glob(pattern, directory, { limit }) {
        const normalized = process.platform === "win32" ? pattern.replaceAll("\\", "/") : pattern;
        const searchPattern = normalized.includes("/") ? normalized : `**/${normalized}`;
        const paths: string[] = [];
        const checkTraversal = () => {
          signal?.throwIfAborted();
          if (trace?.deadline !== undefined && now() >= trace.deadline) throw budgetReached;
        };
        try {
          checkTraversal();
          for await (const path of enumerate(searchPattern, {
            cwd: directory,
            // The filter also runs while traversing directories without matches.
            exclude: () => { checkTraversal(); return false; },
          })) {
            checkTraversal();
            if (trace !== undefined) trace.firstMatchAt ??= now();
            paths.push(path);
            if (paths.length >= limit) break;
          }
        } catch (error) {
          if (error !== budgetReached || trace === undefined) throw error;
          trace.budgetReached = true;
        }
        return paths;
      },
    },
  });
  const definition = create();
  return defineTool({
    ...definition,
    description: "Search for file or folder names by glob. Join returned relative paths to the reported absolute directory. Start in the likely folder, or set a time budget for an exploratory scan of a drive root. A budget stop returns the matches already found and leaves the rest of the scope unsearched.",
    promptSnippet: "Find files and folders by name on a local drive",
    parameters: {
      ...definition.parameters,
      properties: {
        ...definition.parameters.properties,
        budget_ms: {
          ...definition.parameters.properties.limit,
          minimum: 1,
          multipleOf: 1,
          description: "Optional approximate search time in milliseconds. Returns partial results on expiry.",
        },
      },
    },
    async execute(id, input, signal, onUpdate, context) {
      const startedAt = now();
      const trace: FindTrace = input.budget_ms === undefined ? {} : { deadline: startedAt + input.budget_ms };
      const result = await create(signal, trace).execute(id, input, signal, onUpdate, context);
      const matched = trace.firstMatchAt !== undefined;
      const diagnostics = {
        directory: trace.directory,
        elapsed_ms: Math.round(now() - startedAt),
        first_match_ms: trace.firstMatchAt === undefined ? undefined : Math.round(trace.firstMatchAt - startedAt),
        matched,
        limited: trace.budgetReached === true || result.details?.resultLimitReached !== undefined || result.details?.truncation?.truncated === true,
        stop_reason: trace.budgetReached ? "time_budget" : undefined,
      };
      const matches = trace.budgetReached && !matched
        ? [{ type: "text" as const, text: "Time budget reached before a match. The directory was only partially searched." }]
        : result.content;
      return { ...result, content: [...matches, { type: "text" as const, text: JSON.stringify(diagnostics) }] };
    },
  });
}
