import { parseArgs } from 'node:util';
import { normalizeLongOptions } from '../../FightShared/src/args.ts';
import { integer } from '../../FightShared/src/protocol.ts';

export function parseMudArgs(args: string[] = process.argv.slice(2)) {
  return parseArgs({ args: normalizeLongOptions(args, ['port']), allowPositionals: true, options: {
    url: { type: 'string', default: 'ws://127.0.0.1:8080' },
    port: { type: 'string', short: 'p' }, data: { type: 'string' },
    auto: { type: 'boolean' }, list: { type: 'boolean' }, 'no-color': { type: 'boolean' },
    'line-ms': { type: 'string', default: '200' }, help: { type: 'boolean', short: 'h' },
  } });
}

/** port单独使用时连接本机；与url同时使用时只覆盖端口，保留主机、路径和协议。 */
export function resolveMudUrl(options: { url?: string; port?: string }): string {
  const url = options.url ?? 'ws://127.0.0.1:8080';
  if (options.port === undefined) return url;
  const port = integer(options.port, 'port');
  if (port < 1 || port > 65535) throw new Error('连接端口范围为1～65535');
  const address = new URL(url);
  if (!['ws:', 'wss:'].includes(address.protocol)) throw new Error('连接地址必须使用ws://或wss://');
  address.port = String(port);
  return address.toString();
}
