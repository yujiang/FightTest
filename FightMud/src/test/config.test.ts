import { IOServer, createSliceLogger } from '@mosnpm/litesocket';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { parseMudArgs, resolveMudUrl } from '../config.ts';
import { FightServer } from '../../../FightServer/src/server.ts';
import { bindFightServer } from '../../../FightServer/src/network.ts';

test('FightMud三种port写法等价，保持默认URL并允许覆盖自定义URL的端口', () => {
  assert.equal(resolveMudUrl(parseMudArgs([]).values), 'ws://127.0.0.1:8080');
  for (const args of [['-p', '100'], ['-port', '100'], ['--port', '100'], ['-port=100'], ['--port=100']]) {
    assert.equal(resolveMudUrl(parseMudArgs(args).values), 'ws://127.0.0.1:100/');
  }
  assert.equal(resolveMudUrl({ url: 'wss://example.com:8080/game?x=1', port: '100' }), 'wss://example.com:100/game?x=1');
  assert.equal(resolveMudUrl({ url: 'ws://example.com:9000/game' }), 'ws://example.com:9000/game');
  for (const port of ['0', '65536', '-1', '1.5', 'abc']) assert.throws(() => resolveMudUrl({ port }));
  assert.throws(() => parseMudArgs(['-p']));
});

test('FightMud真实入口通过三种port参数连接指定服务端', { timeout: 10000 }, async t => {
  const globals = JSON.parse(readFileSync(new URL('../../resource/assets/json/fight_global_xls.json', import.meta.url), 'utf8')) as Record<number, { id: number; loopType: string }>;
  const global = Object.values(globals).find(row => row.loopType === 'pc');
  assert.ok(global);
  const server = new FightServer({ globalId: global.id });
  const network = new IOServer('FightNetwork', createSliceLogger());
  const stopNetworkBattles = bindFightServer(network, server);
  t.after(() => { stopNetworkBattles(); network.close(); server.close(); });
  assert.equal((await network.listen(0))[0], true);
  const address = network.io.wss.address();
  assert.ok(typeof address !== 'string');
  for (const flag of ['-p', '-port', '--port']) {
    const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [fileURLToPath(new URL('../index.ts', import.meta.url)), flag, String(address.port), '--list'], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    let text = '', errors = '';
    child.stdout.on('data', chunk => { text += chunk; });
    child.stderr.on('data', chunk => { errors += chunk; });
    const closed = once(child, 'close');
    child.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0, errors);
    assert.ok(text.includes(`global=${global.id} mode=pc`), text);
  }
});
