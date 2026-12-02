import type { IOServer, IOClient, IOServerSocket } from '@mosnpm/litesocket';
import { Message, OK } from '../../FightShared/src/protocol.ts';
import type { FightServer } from './server.ts';
import type { BattleNotification, BattleOwnerId, BattlePeer } from './peer.ts';

type SendMessage = (message: number, ...args: unknown[]) => void;
let nextBindingId = 1;

// 将战斗层事件翻译为现有线上协议，两种网络接入共用这一处映射。
function sendNotification(send: SendMessage, event: BattleNotification): void {
  switch (event.type) {
    case 'battle': send(Message.Battle, event.fid, event.messages); break;
    case 'waiting': send(Message.Waiting, event.window); break;
    case 'hint': send(Message.Hint, event.hint); break;
    case 'finished': send(Message.Finished, event.result); break;
    case 'draw': send(Message.Draw, event.request); break;
  }
}

/** 为已有IOServer绑定战斗协议；返回函数供宿主在关闭此网络入口前回收其战斗。 */
export function bindFightServer(network: IOServer, fights: FightServer): () => void {
  const prefix = `ioserver:${nextBindingId++}:`;
  const owners = new Set<BattleOwnerId>();
  const ownerId = (socket: IOServerSocket) => prefix + socket.id;
  network.onCallback(Message.Catalog, () => [OK, fights.catalog()]);
  network.onCallback(Message.Start, (socket, options) => {
    const id = ownerId(socket);
    owners.add(id);
    const peer: BattlePeer = { id, notify: event => sendNotification((...args) => socket.sendMsg(...args), event) };
    return fights.startBattle(peer, options);
  });
  network.onCallback(Message.Input, (socket, request) => fights.submit(ownerId(socket), request));
  network.onMessage(Message.Rendered, (socket, request) => { fights.rendered(ownerId(socket), request); });
  network.onCallback(Message.Stop, socket => {
    fights.stopBattle(ownerId(socket), '已退出本场战斗');
    return [OK];
  });
  // 普通断线自动回收本连接的战斗，其他接入来源继续运行。
  network.onClient('client-disconnect', socket => {
    const id = ownerId(socket);
    owners.delete(id);
    fights.stopBattle(id, '连接已断开');
  });
  return () => {
    for (const id of owners) fights.stopBattle(id, '网络入口已关闭');
    owners.clear();
  };
}

/** 通过主动建立的IOClient接收上游RPC；返回的清理函数供宿主在断线时调用。 */
export function bindFightClient(client: IOClient, fights: FightServer, ownerId: BattleOwnerId): () => void {
  const peer: BattlePeer = { id: ownerId, notify: event => sendNotification((...args) => client.sendMsg(...args), event) };
  client.onCallback(Message.Catalog, () => [OK, fights.catalog()]);
  client.onCallback(Message.Start, options => fights.startBattle(peer, options));
  client.onCallback(Message.Input, request => fights.submit(ownerId, request));
  client.onMessage(Message.Rendered, request => { fights.rendered(ownerId, request); });
  client.onCallback(Message.Stop, () => {
    fights.stopBattle(ownerId, '已退出本场战斗');
    return [OK];
  });
  return () => fights.stopBattle(ownerId, '上游连接已断开');
}
