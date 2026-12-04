/** Command line parsing, kept separate from the CLI entry point so it can be tested. */

export interface ParsedArgs {
  address?: string;
  out?: string;
  format: 'csv' | 'json';
  from?: string;
  to?: string;
  limit?: number;
  successOnly: boolean;
  baseUrl?: string;
  network?: string;
  concurrency?: number;
  quiet: boolean;
  help: boolean;
  /** Decode events with program ABIs (on unless --no-decode). */
  decode: boolean;
  tokenAccounts: string[];
  /** Also write Perp trades to this CSV file. */
  trades?: string;
  /** Merge the history of the address's token accounts (on unless --no-token-accounts). */
  followTokenAccounts: boolean;
  /** Read mint tickers and decimals over RPC (on unless --no-mint-lookup). */
  mintLookup: boolean;
  /** Look up who owns the other side of token transfers (on unless --no-owner-lookup). */
  ownerLookup: boolean;
  rpcUrl?: string;
  /** A Thru API key (thru_…); falls back to the THRU_API_KEY environment variable in the CLI. */
  apiKey?: string;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    format: 'csv', successOnly: false, quiet: false, help: false, decode: true, tokenAccounts: [], followTokenAccounts: true, mintLookup: true, ownerLookup: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    switch (arg) {
      case '-h': case '--help': parsed.help = true; break;
      case '-q': case '--quiet': parsed.quiet = true; break;
      case '--success-only': parsed.successOnly = true; break;
      case '--no-decode': parsed.decode = false; break;
      case '--trades': parsed.trades = next(); break;
      case '--no-token-accounts': parsed.followTokenAccounts = false; break;
      case '--no-mint-lookup': parsed.mintLookup = false; break;
      case '--no-owner-lookup': parsed.ownerLookup = false; break;
      case '--rpc-url': parsed.rpcUrl = next(); break;
      case '--api-key': parsed.apiKey = next(); break;
      case '--token-account': {
        const value = next();
        if (!/^ta[A-Za-z0-9_-]{44}$/.test(value)) throw new Error(`--token-account must be a Thru address: ${value}`);
        parsed.tokenAccounts.push(value);
        break;
      }
      case '-o': case '--out': parsed.out = next(); break;
      case '--from': parsed.from = next(); break;
      case '--to': parsed.to = next(); break;
      case '--base-url': parsed.baseUrl = next(); break;
      case '-n': case '--network': {
        const value = next();
        if (!/^[a-z][a-z0-9-]*$/.test(value)) throw new Error(`--network must be a network name such as alphanet or betanet: ${value}`);
        parsed.network = value;
        break;
      }
      case '--limit': parsed.limit = Number(next()); break;
      case '--concurrency': parsed.concurrency = Number(next()); break;
      case '-f': case '--format': {
        const value = next();
        if (value !== 'csv' && value !== 'json') throw new Error(`Unknown format: ${value}`);
        parsed.format = value;
        break;
      }
      default:
        if (arg === undefined) break;
        if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
        if (parsed.address === undefined) parsed.address = arg;
        else throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  for (const [name, value] of [['--from', parsed.from], ['--to', parsed.to]] as const) {
    if (value !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(`${name} must be a date as YYYY-MM-DD`);
    }
  }
  if (parsed.limit !== undefined && (!Number.isInteger(parsed.limit) || parsed.limit < 1)) {
    throw new Error('--limit must be a positive whole number');
  }
  return parsed;
}
