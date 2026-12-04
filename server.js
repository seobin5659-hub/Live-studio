/**
 * 마크 생존자 3D - 방 코드(Room Code) 기반 실시간 멀티플레이 서버 (server.js)
 *
 * [실행 방법]
 * 1. 터미널에서 패키지 설치: npm init -y && npm install ws
 * 2. 서버 실행: node server.js
 * 3. 기본 포트: ws://localhost:8080
 */

const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const wss = new WebSocket.Server({ port: PORT });

// 방 코드별 상태 관리: roomCode -> { players: Map, worldChanges: Map, shieldRadius: number, timeOfDay: number }
const rooms = new Map();

function getOrCreateRoom(rawCode) {
    const code = (String(rawCode || 'SURVIVAL').trim().toUpperCase()) || 'SURVIVAL';
    if (!rooms.has(code)) {
        rooms.set(code, {
            code,
            players: new Map(),
            worldChanges: new Map(),
            shieldRadius: 6.0,
            timeOfDay: 0.22
        });
    }
    return rooms.get(code);
}

// 특정 방(roomCode)에 속한 플레이어들에게만 JSON 메시지 브로드캐스트
function broadcastToRoom(roomCode, data, excludeWs = null) {
    const payload = JSON.stringify(data);
    wss.clients.forEach((client) => {
        if (
            client !== excludeWs &&
            client.readyState === WebSocket.OPEN &&
            client.roomCode === roomCode
        ) {
            client.send(payload);
        }
    });
}

// 모든 활성 방의 낮/밤 시간 진행
setInterval(() => {
    rooms.forEach((room) => {
        room.timeOfDay = (room.timeOfDay + 0.00045) % 1.0;
    });
}, 100);

function leaveCurrentRoom(ws) {
    if (!ws.roomCode || !ws.playerId) return;
    const room = rooms.get(ws.roomCode);
    if (room) {
        const leaving = room.players.get(ws.playerId);
        room.players.delete(ws.playerId);
        broadcastToRoom(ws.roomCode, {
            type: 'PLAYER_LEAVE',
            id: ws.playerId
        }, ws);

        if (leaving) {
            console.log(`[퇴장][방:${ws.roomCode}] ${leaving.nickname} (${ws.playerId}) | 남은 인원: ${room.players.size}명`);
        }

        // 방에 아무도 남지 않으면 메모리 정리
        if (room.players.size === 0) {
            rooms.delete(ws.roomCode);
            console.log(`[방 삭제] 빈 방 정리됨: ${ws.roomCode}`);
        }
    }
    ws.roomCode = null;
}

wss.on('connection', (ws) => {
    const playerId = 'P_' + Math.random().toString(36).substring(2, 8).toUpperCase();
    ws.playerId = playerId;
    ws.roomCode = null;

    ws.on('message', (rawMessage) => {
        let msg;
        try {
            msg = JSON.parse(rawMessage);
        } catch (err) {
            return;
        }

        // 1. 방 코드로 입장 (JOIN_ROOM)
        if (msg.type === 'JOIN_ROOM') {
            leaveCurrentRoom(ws);

            const room = getOrCreateRoom(msg.roomCode);
            ws.roomCode = room.code;

            const playerObj = {
                id: playerId,
                nickname: (typeof msg.nickname === 'string' && msg.nickname.trim())
                    ? msg.nickname.trim().slice(0, 12)
                    : `생존자_${playerId.slice(2, 6)}`,
                x: 0,
                y: 0.5,
                z: 4,
                yaw: 0,
                pitch: 0,
                heldItem: 'wood_sword'
            };
            room.players.set(playerId, playerObj);

            console.log(`[입장][방:${room.code}] ${playerObj.nickname} (${playerId}) | 현재 인원: ${room.players.size}명`);

            // 본인에게 현재 방의 지형 변경 내역, 모닥불 보호막 크기, 접속자 목록 전달
            ws.send(JSON.stringify({
                type: 'INIT',
                selfId: playerId,
                roomCode: room.code,
                players: Array.from(room.players.values()),
                worldChanges: Array.from(room.worldChanges.entries()),
                shieldRadius: room.shieldRadius,
                timeOfDay: room.timeOfDay
            }));

            // 같은 방의 다른 플레이어들에게 신규 입장 알림
            broadcastToRoom(room.code, {
                type: 'PLAYER_JOIN',
                player: playerObj
            }, ws);
            return;
        }

        // 방에 입장한 이후의 실시간 동기화 이벤트 처리
        const room = rooms.get(ws.roomCode);
        if (!room) return;
        const p = room.players.get(playerId);
        if (!p) return;

        switch (msg.type) {
            case 'MOVE':
                p.x = Number(msg.x) || 0;
                p.y = Number(msg.y) || 0.5;
                p.z = Number(msg.z) || 0;
                p.yaw = Number(msg.yaw) || 0;
                p.pitch = Number(msg.pitch) || 0;
                if (msg.heldItem !== undefined) p.heldItem = msg.heldItem;

                broadcastToRoom(room.code, {
                    type: 'PLAYER_MOVE',
                    id: playerId,
                    nickname: p.nickname,
                    x: p.x,
                    y: p.y,
                    z: p.z,
                    yaw: p.yaw,
                    pitch: p.pitch,
                    heldItem: p.heldItem
                }, ws);
                break;

            case 'BLOCK_PLACE': {
                const key = `${msg.x},${msg.y},${msg.z}`;
                room.worldChanges.set(key, { action: 'place', type: msg.blockType });
                broadcastToRoom(room.code, {
                    type: 'BLOCK_PLACE',
                    x: msg.x,
                    y: msg.y,
                    z: msg.z,
                    blockType: msg.blockType
                }, ws);
                break;
            }

            case 'BLOCK_BREAK': {
                const key = `${msg.x},${msg.y},${msg.z}`;
                room.worldChanges.set(key, { action: 'break' });
                broadcastToRoom(room.code, {
                    type: 'BLOCK_BREAK',
                    x: msg.x,
                    y: msg.y,
                    z: msg.z
                }, ws);
                break;
            }

            case 'CAMPFIRE_FEED':
                room.shieldRadius = Math.min(24.0, room.shieldRadius + 0.5);
                broadcastToRoom(room.code, {
                    type: 'SHIELD_UPDATE',
                    shieldRadius: room.shieldRadius,
                    by: p.nickname
                });
                break;

            case 'CHAT':
                if (typeof msg.text === 'string' && msg.text.trim()) {
                    broadcastToRoom(room.code, {
                        type: 'CHAT',
                        id: playerId,
                        nickname: p.nickname,
                        text: msg.text.trim().slice(0, 120)
                    });
                }
                break;
        }
    });

    ws.on('close', () => {
        leaveCurrentRoom(ws);
    });
});

console.log(`🚀 마크 생존자 3D 방 코드 멀티플레이 서버가 포트 ${PORT}에서 실행 중입니다.`);
