const HERMES_FLAGS = new Set(["--url", "--command", "--args", "--env", "--auth", "--preset"]);

export function parseHermesArgs(args: string[]): { name: string; spec: Record<string, unknown> } | { error: string } {
  if (args.length === 0) {
    return { error: "Usage: mcpx hermes mcp add <name> --url <url> | --command <cmd>" };
  }

  let name: string | undefined;
  let url: string | undefined;
  let command: string | undefined;
  const envVars: string[] = [];
  const commandArgs: string[] = [];
  const positionals: string[] = [];
  let hasAuth = false;
  let hasPreset = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }

    if (arg === "--url") {
      if (i + 1 >= args.length) return { error: "Missing value for --url." };
      url = args[++i];
    } else if (arg === "--command") {
      if (i + 1 >= args.length) return { error: "Missing value for --command." };
      command = args[++i];
    } else if (arg === "--args") {
      while (i + 1 < args.length && !HERMES_FLAGS.has(args[i + 1])) {
        commandArgs.push(args[++i]);
      }
    } else if (arg === "--env" || arg === "-e") {
      if (i + 1 >= args.length) return { error: "Missing value for --env." };
      envVars.push(args[++i]);
    } else if (arg === "--auth") {
      hasAuth = true;
      if (i + 1 < args.length && !HERMES_FLAGS.has(args[i + 1])) i++;
    } else if (arg === "--preset") {
      hasPreset = true;
      if (i + 1 < args.length) i++;
    } else if (!arg.startsWith("-")) {
      if (!name) name = arg;
      else positionals.push(arg);
    } else if (command) {
      commandArgs.push(arg);
    }
  }

  if (!name) {
    return { error: "Server name is required." };
  }

  if (hasAuth) {
    return { error: "--auth is not supported. Use `mcpx auth` to configure auth after adding the server." };
  }

  if (hasPreset) {
    return { error: "--preset is not supported. Use `mcpx add` directly for advanced configuration." };
  }

  if (url && command) {
    return { error: "Cannot combine --url and --command. Specify one transport mode." };
  }

  if (!url && !command && positionals.length > 0) {
    if (positionals.length === 1 && /^https?:\/\//i.test(positionals[0])) {
      url = positionals[0];
    } else {
      command = positionals[0];
      commandArgs.push(...positionals.slice(1));
    }
  }

  if (url) {
    return { name, spec: { transport: "http", url } };
  }

  if (command) {
    const spec: Record<string, unknown> = { transport: "stdio", command };
    if (commandArgs.length > 0) {
      spec.args = commandArgs;
    }
    if (envVars.length > 0) {
      const envObj: Record<string, string> = {};
      for (const e of envVars) {
        const eqIndex = e.indexOf("=");
        if (eqIndex > 0) {
          envObj[e.slice(0, eqIndex)] = e.slice(eqIndex + 1);
        }
      }
      spec.env = envObj;
    }
    return { name, spec };
  }

  return { error: "Either --url or --command is required." };
}
