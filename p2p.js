import { joinRoom } from 'https://esm.run/trystero';

/**
 * Shared P2P room helper with mesh gossip relay ("bus") and ghost-player cleanup.
 */
export function createP2PClient({ appId, onLog, onPlayersChange, onEvent, onSyncRequest, onSyncReceive }) {
  let room = null;
  let myPeerId = null;
  let myName = 'プレイヤー';
  let busAction = null;
  let syncAction = null;
  let msgSeq = 0;
  const seenMsgIds = new Set();
  let players = {}; // { [peerId]: { name } }

  function emit(type, payload) {
    if (!busAction || !myPeerId) return;
    const id = `${myPeerId}:${++msgSeq}:${Date.now()}`;
    seenMsgIds.add(id);
    busAction.send({ id, type, from: myPeerId, payload });
  }

  function removePlayer(pid) {
    if (!players[pid]) return;
    const name = players[pid].name;
    delete players[pid];
    emit('leave', { peerId: pid });
    onLog?.(`${name} をリストから除外しました`);
    onPlayersChange?.(players, myPeerId);
  }

  async function join(roomId, name) {
    if (room) {
      await room.leave();
    }
    myName = name || 'プレイヤー';
    players = {};
    seenMsgIds.clear();

    room = joinRoom({ appId, identity: 'none' }, roomId);
    const self = await room.getSelf();
    myPeerId = self.peerId;
    players[myPeerId] = { name: myName };

    busAction = room.makeAction('bus');
    syncAction = room.makeAction('sync');

    busAction.onMessage((envelope) => {
      if (!envelope || !envelope.id || seenMsgIds.has(envelope.id)) return;
      seenMsgIds.add(envelope.id);

      if (envelope.type === 'hello') {
        players[envelope.from] = { name: envelope.payload.name };
        onPlayersChange?.(players, myPeerId);
      } else if (envelope.type === 'leave') {
        const pid = envelope.payload.peerId;
        if (players[pid]) {
          const leftName = players[pid].name;
          delete players[pid];
          onLog?.(`${leftName} が退出しました`);
          onPlayersChange?.(players, myPeerId);
        }
        onEvent?.('leave', envelope.from, envelope.payload);
      } else {
        onEvent?.(envelope.type, envelope.from, envelope.payload);
      }

      busAction.send(envelope);
    });

    room.onPeerJoin(({ peerId }) => {
      if (!players[peerId]) {
        players[peerId] = { name: `ゲスト(${peerId.slice(0, 4)})` };
      }
      emit('hello', { name: myName });
      const syncData = onSyncRequest?.(peerId, players);
      if (syncData) {
        syncAction.send({ ...syncData, players }, { target: peerId });
      }
      onLog?.(`友達が参加しました (${peerId.slice(0, 6)}...)`);
      onPlayersChange?.(players, myPeerId);
    });

    room.onPeerLeave(({ peerId }) => {
      if (players[peerId]) {
        const leftName = players[peerId].name;
        delete players[peerId];
        emit('leave', { peerId });
        onLog?.(`${leftName} が退出しました`);
        onEvent?.('leave', peerId, { peerId });
        onPlayersChange?.(players, myPeerId);
      }
    });

    room.onError((err) => {
      onLog?.(`接続エラー: ${err.code} (${err.message})`);
    });

    syncAction.onMessage((data, { peerId }) => {
      if (data.players) {
        for (const [pid, info] of Object.entries(data.players)) {
          if (pid === myPeerId) continue;
          if (!players[pid] || !info.name.startsWith('ゲスト(')) {
            players[pid] = info;
          }
        }
      }
      onSyncReceive?.(data, peerId);
      onPlayersChange?.(players, myPeerId);
    });

    onPlayersChange?.(players, myPeerId);
    return myPeerId;
  }

  return {
    join,
    emit,
    removePlayer,
    getMyPeerId: () => myPeerId,
    getPlayers: () => players,
    getPlayerName: (pid) => players[pid]?.name || `ゲスト(${String(pid).slice(0, 4)})`,
    getSortedIds: () => Object.keys(players).sort()
  };
}
