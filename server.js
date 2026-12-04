/**
 * 마크 생존자 3D - HTTP 웹페이지 서빙 + WebSocket 실시간 멀티플레이 서버 (server.js)
 *
 * [실행 방법]
 * 1. 패키지 설치: npm install
 * 2. 서버 실행: node server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;

// index.html 파일 경로를 여러 위치에서 자동으로 탐색
function findIndexHtmlPath() {
    const candidates = [
        path.join(__dirname, 'index.html'),
        path.join(__dirname, 'public', 'index.html'),
        path.join(process.cwd(), 'index.html'),
        path.join(process.cwd(), 'public', 'index.html')
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

// 브라우저로 접속 시 index.html을 바로 띄워주는 HTTP 서버
const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    if (cleanUrl === '/' || cleanUrl === '/index.html') {
        const htmlPath = findIndexHtmlPath();
        if (!htmlPath) {
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('서버는 정상 작동 중입니다! GitHub 저장소에 server.js와 같은 폴더에 index.html을 올려주세요.');
            return;
        }
        fs.readFile(htmlPath, (err, data) => {
            if (err) {
                res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('index.html 읽기 오류: ' + err.message);
                return;
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(data);
        });
    } else if (cleanUrl === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    } else {
        res.writeHead(404);
        res.end('Not Found');
    }
});

// 같은 포트에서 WebSocket 멀티플레이 서버 동시 실행
const wss = new WebSocket.Server({ server });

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
            timeOfDay: 0.22,
            dayCount: 1
        });
    }
    return rooms.get(code);
}

// 특정 방(roomCode)에 속한 플레이어들에게만 JSON 메시지 브로드캐스트
// 활성 방 시간 진행 및 주기적 시간 동기화 방송
let tickCounter = 0;
setInterval(() => {
    tickCounter++;
    rooms.forEach((room) => {
        const prevTime = room.timeOfDay;
        room.timeOfDay = (room.timeOfDay + 0.00045) % 1.0;
        if (room.timeOfDay < prevTime) {
            room.dayCount = (room.dayCount || 1) + 1;
        }
        if (tickCounter % 20 === 0 && room.players.size > 0) {
            broadcastToRoom(room.code, {
                type: 'TIME_SYNC',
                timeOfDay: room.timeOfDay,
                dayCount: room.dayCount
            });
        }
    });
}, 100);

// Render 등 클라우드 환경에서 WebSocket 연결이 유휴 상태로 끊어지지 않도록 하트비트 유지
const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
    });
}, 25000);

wss.on('close', () => {
    clearInterval(heartbeatInterval);
});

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

        if (room.players.size === 0) {
            rooms.delete(ws.roomCode);
            console.log(`[방 삭제] 빈 방 정리됨: ${ws.roomCode}`);
        }
    }
    ws.roomCode = null;
}

wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
        ws.isAlive = true;
    });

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
            // 본인에게 현재 방의 월드 변경 내역, 모닥불 보호막, 시간, 접속자 목록 전송
            ws.send(JSON.stringify({
                type: 'INIT',
                selfId: playerId,
                roomCode: room.code,
                players: Array.from(room.players.values()),
                worldChanges: Array.from(room.worldChanges.entries()),
                shieldRadius: room.shieldRadius,
                timeOfDay: room.timeOfDay,
                dayCount: room.dayCount || 1
            }));

            // 같은 방 다른 플레이어들에게 신규 입장 알림
            broadcastToRoom(room.code, {
                type: 'PLAYER_JOIN',
                player: playerObj
            }, ws);
            return;
        }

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
                const bx = Math.round(Number(msg.x));
                const by = Math.round(Number(msg.y));
                const bz = Math.round(Number(msg.z));
                if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) break;
                const key = `${bx},${by},${bz}`;
                room.worldChanges.set(key, { action: 'place', type: msg.blockType });
                broadcastToRoom(room.code, {
                    type: 'BLOCK_PLACE',
                    x: bx,
                    y: by,
                    z: bz,
                    blockType: msg.blockType
                }, ws);
                break;
            }

            case 'BLOCK_BREAK': {
                const bx = Math.round(Number(msg.x));
                const by = Math.round(Number(msg.y));
                const bz = Math.round(Number(msg.z));
                if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) break;
                const key = `${bx},${by},${bz}`;
                room.worldChanges.set(key, { action: 'break' });
                broadcastToRoom(room.code, {
                    type: 'BLOCK_BREAK',
                    x: bx,
                    y: by,
                    z: bz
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

            case 'SWING':
                broadcastToRoom(room.code, {
                    type: 'PLAYER_SWING',
                    id: playerId
                }, ws);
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

server.listen(PORT, () => {
    console.log(`🚀 마크 생존자 3D 웹 + 멀티플레이 서버가 포트 ${PORT}에서 실행 중입니다.`);
});
