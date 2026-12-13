export function parseOpenClawArgs(args: string[]): { name: string; spec: Record<string, unknown> } | { error: string } {
  if (args.length === 0) {
    return { error: "Usage: mcpx openclaw mcp add <name> --url <url> | --command <cmd>" };
  }

  let name: string | undefined;
  let url: string | undefined;
  let command: string | undefined;
  const headers: string[] = [];
  const envVars: string[] = [];
  const commandArgs: string[] = [];
  const positionals: string[] = [];
  let cwd: string | undefined;
  let hasAuthOAuth = false;
  let hasInclude = false;
  let hasExclude = false;
  let hasTimeout = false;
  let hasConnectTimeout = false;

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
    } else if (arg === "--transport") {
      if (i + 1 < args.length) i++;
    } else if (arg === "--header" || arg === "-H") {
      if (i + 1 >= args.length) return { error: "Missing value for --header." };
      headers.push(args[++i]);
    } else if (arg === "--arg") {
      if (i + 1 >= args.length) return { error: "Missing value for --arg." };
      commandArgs.push(args[++i]);
    } else if (arg === "--env" || arg === "-e") {
      if (i + 1 >= args.length) return { error: "Missing value for --env." };
      envVars.push(args[++i]);
    } else if (arg === "--cwd") {
      if (i + 1 >= args.length) return { error: "Missing value for --cwd." };
      cwd = args[++i];
    } else if (arg === "--auth") {
      if (i + 1 < args.length && args[++i] === "oauth") {
        hasAuthOAuth = true;
      }
    } else if (arg.startsWith("--include")) {
      hasInclude = true;
      if (!arg.includes("=") && i + 1 < args.length && !args[i + 1].startsWith("--")) i++;
    } else if (arg.startsWith("--exclude")) {
      hasExclude = true;
      if (!arg.includes("=") && i + 1 < args.length && !args[i + 1].startsWith("--")) i++;
    } else if (arg === "--timeout") {
      hasTimeout = true;
      if (i + 1 < args.length) i++;
    } else if (arg === "--connect-timeout") {
      hasConnectTimeout = true;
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

  if (hasAuthOAuth) {
    return { error: "--auth oauth is not supported. Use `mcpx auth` to configure auth after adding the server." };
  }

  if (hasInclude || hasExclude) {
    return { error: "--include/--exclude are not supported. Use `mcpx add` directly for advanced configuration." };
  }

  if (url && command) {
    return { error: "Cannot combine --url and --command. Specify one transport mode." };
  }

  if (hasTimeout) {
    return { error: "--timeout is not supported. Configure timeouts in the server config after adding." };
  }

  if (hasConnectTimeout) {
    return { error: "--connect-timeout is not supported. Configure timeouts in the server config after adding." };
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
    const spec: Record<string, unknown> = {
      transport: "http",
      url
    };
    if (headers.length > 0) {
      const headerObj: Record<string, string> = {};
      for (const h of headers) {
        const colonIndex = h.indexOf(":");
        if (colonIndex > 0 && !h.includes("=")) {
          headerObj[h.slice(0, colonIndex).trim()] = h.slice(colonIndex + 1).trim();
        } else {
          const eqIndex = h.indexOf("=");
          if (eqIndex > 0) headerObj[h.slice(0, eqIndex).trim()] = h.slice(eqIndex + 1);
        }
      }
      spec.headers = headerObj;
    }
    return { name, spec };
  }

  if (command) {
    const spec: Record<string, unknown> = {
      transport: "stdio",
      command
    };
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
    if (cwd) {
      spec.cwd = cwd;
    }
    return { name, spec };
  }

  return { error: "Either --url or --command is required." };
}
