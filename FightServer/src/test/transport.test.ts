import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { IOServer, IOClient, createSliceLogger } from '@mosnpm/litesocket';
import { FightCmdEnum, getFight } from '@mosnpm/tb';
import { FightServer } from '../server.ts';
import { bindFightServer, bindFightClient } from '../network.ts';
import type { BattleNotification, BattlePeer } from '../peer.ts';
import type { InputWindow, RenderRequest } from '../../../FightShared/src/protocol.ts';
import { Message, OK, FAILED } from '../../../FightShared/src/protocol.ts';
import { globalIdFor } from './fixtures.ts';

async function until(predicate: () => unknown) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('等待战斗接入事件超时');
}

// 战斗管理器无需创建网络连接，本地调用也能开战、校验归属、输入和收尾。
test('FightServer独立接收本地请求并通过事件回调输出', { timeout: 10000 }, async t => {
  const fights = new FightServer({ globalId: globalIdFor('pc'), actionMs: 0 });
  t.after(() => fights.close());
  const events: BattleNotification[] = [];
  const peer: BattlePeer = { id: 'local:1', notify: event => events.push(structuredClone(event)) };
  const started = fights.startBattle(peer, { fightId: 361 });
  assert.ok(started[0] === OK);
  await until(() => events.some(event => event.type === 'waiting' && event.window.units.length));
  const waiting = events.find(event => event.type === 'waiting');
  assert.ok(waiting?.type === 'waiting');
  const window = waiting.window;
  const request = { fid: window.fid, requestId: window.requestId, turn: window.turn, uid: window.units[0].uid, input: { cmd: FightCmdEnum.defend } };
  assert.equal((await fights.submit('other', request))[0], FAILED);
  assert.equal((await fights.submit(peer.id, request))[0], OK);
  fights.stopBattle(peer.id, '本地调用结束');
  await until(() => events.some(event => event.type === 'finished'));
  assert.equal(fights.sessions.size, 0);
  assert.equal(getFight(started[1].fid), undefined);
  assert.ok(events.some(event => event.type === 'battle'));
});

// IOClient可主动连接上游后接收RPC，断线清理只影响这个来源的战斗。
test('IOClient接入开战、输入和退出，上游断线不影响本地来源', { timeout: 10000 }, async t => {
  const fights = new FightServer({ globalId: globalIdFor('pc'), actionMs: 0 });
  const upstream = new IOServer('upstream-test', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  const worker = new IOClient('fight-worker', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  const dispose = bindFightClient(worker, fights, 'upstream:1');
  t.after(() => { dispose(); worker.destroy('测试结束'); upstream.close(); fights.close(); });
  assert.equal((await upstream.listen(0))[0], true);
  const address = upstream.io.wss.address();
  assert.ok(typeof address !== 'string');
  let window: InputWindow | undefined;
  let finished = false;
  upstream.onMessage(Message.Waiting, (_socket, value: InputWindow) => { window = value; });
  upstream.onMessage(Message.Finished, () => { finished = true; });
  upstream.onMessage(Message.Draw, (socket, request: RenderRequest) => { socket.sendMsg(Message.Rendered, request); });
  assert.equal((await worker.connectServer(`ws://127.0.0.1:${address.port}`, dispose))[0], true);
  const socket = upstream.findById(worker.getSocketId());
  assert.ok(socket);
  assert.equal((await socket.asendCallback(Message.Catalog))[0], OK);
  assert.equal((await socket.asendCallback(Message.Start, { fightId: 361, waitRender: true }))[0], OK);
  await until(() => window?.units.length);
  const current = window!;
  assert.equal((await socket.asendCallback(Message.Input, {
    fid: current.fid, requestId: current.requestId, turn: current.turn, uid: current.units[0].uid,
    input: { cmd: FightCmdEnum.defend },
  }))[0], OK);
  assert.equal((await socket.asendCallback(Message.Stop))[0], OK);
  await until(() => finished);
  assert.equal(fights.sessions.size, 0);

  assert.equal(fights.startBattle({ id: 'local:1', notify: () => {} }, { fightId: 361 })[0], OK);
  assert.equal((await socket.asendCallback(Message.Start, { fightId: 361 }))[0], OK);
  assert.equal(fights.sessions.size, 2);
  upstream.kickoff(worker.getSocketId(), '模拟上游断线');
  await until(() => !fights.sessions.has('upstream:1'));
  assert.equal(fights.sessions.size, 1);
  assert.ok(fights.sessions.has('local:1'));
});

// 两个监听入口共用管理器时，连接号可以重复，关闭一个入口不影响另一个。
test('多个IOServer入口共用FightServer且保持来源隔离', { timeout: 10000 }, async t => {
  const fights = new FightServer({ globalId: globalIdFor('pc'), actionMs: 0 });
  const gateways = [0, 1].map(() => {
    const network = new IOServer('shared-fights-test', createSliceLogger());
    return { network, stopBattles: bindFightServer(network, fights) };
  });
  const clients: IOClient[] = [];
  t.after(() => { clients.forEach(client => client.destroy('测试结束')); gateways.forEach(({ network, stopBattles }) => { stopBattles(); network.close(); }); fights.close(); });
  for (const { network: gateway } of gateways) {
    assert.equal((await gateway.listen(0))[0], true);
    const address = gateway.io.wss.address();
    assert.ok(typeof address !== 'string');
    const client = new IOClient('gateway-test', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
    clients.push(client);
    assert.equal((await client.connectServer(`ws://127.0.0.1:${address.port}`))[0], true);
    assert.equal((await client.asendCallback(Message.Start, { fightId: 361 }))[0], OK);
  }
  assert.equal(fights.sessions.size, 2);
  gateways[0].stopBattles();
  gateways[0].network.close();
  assert.equal(fights.sessions.size, 1);
  assert.equal((await clients[1].asendCallback(Message.Catalog))[0], OK);
  await clients[1].asendCallback(Message.Stop);
  assert.equal(fights.sessions.size, 0);
});
