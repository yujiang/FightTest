import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { IOServer, IOClient, createSliceLogger } from '@mosnpm/litesocket';
import { FightCmdEnum, setFightGlobalData } from '@mosnpm/tb';
import { FightServer } from '../server.ts';
import { bindFightServer } from '../network.ts';
import { runMud } from '../../../FightMud/src/client.ts';
import { FightMsgEnum, OK } from '../../../FightShared/src/protocol.ts';
import type { InputWindow } from '../../../FightShared/src/protocol.ts';

async function host(t: TestContext) {
  const globals = JSON.parse(readFileSync(new URL('../../resource/assets/json/fight_global_xls.json', import.meta.url), 'utf8')) as Record<number, { id: number; loopType: string }>;
  const global = Object.values(globals).find(row => row.loopType === 'west');
  assert.ok(global);
  const server = new FightServer({ globalId: global.id, actionMs: 0 });
  const network = new IOServer('FightNetwork', createSliceLogger());
  const stopNetworkBattles = bindFightServer(network, server);
  setFightGlobalData({ waitInputSec: 1.3, maxTurn: 1 });
  t.after(() => { stopNetworkBattles(); network.close(); server.close(); });
  assert.equal((await network.listen(0))[0], true);
  const address = network.io.wss.address();
  assert.ok(typeof address !== 'string');
  return { server, url: `ws://127.0.0.1:${address.port}` };
}

async function until(predicate: () => unknown) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('等待西游倒计时事件超时');
}

test('西游输入窗口下发真实剩余时间，提交部分指令不重置，超时清除', { timeout: 10000 }, async t => {
  const { server, url } = await host(t);
  const client = new IOClient('countdown-test', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  t.after(() => client.destroy('测试结束'));
  const windows: InputWindow[] = [];
  client.onMessage(FightMsgEnum.Waiting, (window: InputWindow) => { windows.push(window); });
  assert.equal((await client.connectServer(url))[0], true);
  assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], OK);
  await until(() => windows.some(window => window.units.length >= 2));
  const first = windows.find(window => window.units.length >= 2)!;
  assert.ok(first.remainingMs !== undefined && first.remainingMs > 1000 && first.remainingMs <= 1300);
  await delay(250);
  assert.equal((await client.asendCallback(FightMsgEnum.Input, {
    fid: first.fid, requestId: first.requestId, turn: first.turn, uid: first.units[0].uid,
    input: { cmd: FightCmdEnum.defend },
  }))[0], OK);
  await until(() => windows.some(window => window.units.length === first.units.length - 1));
  const partial = windows.find(window => window.units.length === first.units.length - 1)!;
  assert.equal(partial.requestId, first.requestId);
  assert.ok(partial.remainingMs !== undefined && partial.remainingMs < first.remainingMs! - 150);
  await until(() => windows.some(window => !window.units.length));
  assert.equal(windows.find(window => !window.units.length)?.remainingMs, undefined);
  await until(() => server.sessions.size === 0);
});

test('FightMud显示逐秒倒计时，超时自动离开旧输入提示并返回大厅', { timeout: 10000 }, async t => {
  const { server, url } = await host(t);
  const input = new PassThrough();
  let text = '';
  const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
  const task = runMud({ url, lineMs: 0, color: false }, input, output);
  t.after(() => input.destroy());
  await until(() => text.includes('FightMud > '));
  input.write('f 361\n');
  await until(() => text.includes('西游输入剩余 2 秒'));
  await until(() => text.includes('西游输入剩余 1 秒'));
  await until(() => text.includes('已返回大厅'));
  assert.equal(server.sessions.size, 0);
  assert.doesNotMatch(text, /已退出本场战斗/);
  input.end('quit\n');
  assert.equal(await task, 0);
});

test('交互终端刷新倒计时保留正在输入的指令', { timeout: 10000 }, async t => {
  const { server, url } = await host(t);
  const input = Object.assign(new PassThrough(), { isTTY: true });
  let text = '';
  const output = Object.assign(new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } }), { isTTY: true, columns: 100 });
  const task = runMud({ url, lineMs: 0, color: false }, input, output);
  t.after(() => input.destroy());
  await until(() => text.includes('FightMud > '));
  input.write('fight 361\n');
  await until(() => text.includes('指令 > '));
  const session = [...server.sessions.values()][0];
  const uid = session.window!.units[0].uid;
  input.write('d');
  await until(() => text.includes('[剩余 1 秒]'));
  input.write('\n');
  await until(() => session.fight.getUnitById(uid).input?.cmd === FightCmdEnum.defend);
  assert.doesNotMatch(text, /未知指令/);
  input.end('quit\n');
  assert.equal(await task, 0);
  assert.equal(server.sessions.size, 0);
});
