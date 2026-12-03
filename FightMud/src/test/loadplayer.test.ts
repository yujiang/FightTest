import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { IOServer, createSliceLogger } from '@mosnpm/litesocket';
import { runMud } from '../client.ts';
import { FightMsgEnum, OK, FAILED } from '../../../FightShared/src/protocol.ts';
import type { StartOptions } from '../../../FightShared/src/protocol.ts';

// 使用真实网络检查多次大厅开战请求，显式覆盖及未知队伍均不会修改已加载的默认攻方。
test('大厅加载攻方持续生效，可切换且拒绝未知队伍', { timeout: 10000 }, async t => {
  const globals = JSON.parse(readFileSync(new URL('../../resource/assets/json/fight_global_xls.json', import.meta.url), 'utf8')) as Record<string, { id: number }>;
  const globalId = Object.values(globals)[0].id;
  const network = new IOServer('loadplayer-test', createSliceLogger());
  t.after(() => network.close());
  const starts: StartOptions[] = [];
  network.onCallback(FightMsgEnum.Catalog, () => [OK, {
    globalId, mode: 'pc', fights: [], sides: [0, 123, 456].map(id => ({ id })),
  }]);
  network.onCallback(FightMsgEnum.Start, (_socket, options: StartOptions) => {
    starts.push(options);
    // 只观察开战请求，让客户端留在大厅继续验证后续命令。
    return [FAILED, '测试宿主未启动战斗'];
  });
  assert.equal((await network.listen(0))[0], true);
  const address = network.io.wss.address();
  assert.ok(address && typeof address !== 'string');
  const input = Readable.from([
    'fight 361\nlp 123\nfight 361\nfight 361 456\nfight 362\n' +
    'loadplayer 456\nfight 361\nlp 999\nfight 361\nlp 0\nf 361\nquit\n',
  ]);
  let text = '';
  const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
  assert.equal(await runMud({ url: `ws://127.0.0.1:${address.port}`, lineMs: 0, color: false }, input, output), 0);
  assert.deepEqual(starts.map(request => request.aside), [undefined, 123, 456, 123, 456, 456, 0]);
  assert.match(text, /后续战斗默认攻方队伍：123/);
  assert.match(text, /未知 side：999/);
});
