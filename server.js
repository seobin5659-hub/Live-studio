/**
 * 마크 생존자 3D - 초경량 저지연(Zero-Lag) HTTP + WebSocket 멀티플레이 서버 (server.js)
 * 레이드(습격) 동기화, 시간/명령어 방송, 무압축 초고속 패킷 지원
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;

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

const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    if (cleanUrl === '/' || cleanUrl === '/index.html') {
        const htmlPath = findIndexHtmlPath();
        if (!htmlPath) {
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('서버 실행 중! GitHub 저장소에 server.js와 같은 폴더에 index.html을 올려주세요.');
            return;
        }
        fs.readFile(htmlPath, (err, data) => {
            if (err) {
                res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('index.html 읽기 오류: ' + err.message);
                return;
            }
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-cache'
            });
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

// perMessageDeflate: false 로 설정해 실시간 게임 소형 패킷 압축 지연(CPU 렉) 제거
const wss = new WebSocket.Server({ server, perMessageDeflate: false });

const rooms = new Map();

function getOrCreateRoom(rawCode) {
    const code = (String(rawCode || 'SURVIVAL').trim().toUpperCase()) || 'SURVIVAL';
    if (!rooms.has(code)) {
        rooms.set(code, {
            code,
            players: new Map(),
            clients: new Set(),
            worldChanges: new Map(),
            shieldRadius: 6.0,
            timeOfDay: 0.22,
            dayCount: 1,
            raidActive: false
        });
    }
    return rooms.get(code);
}

// 초고속 방 브로드캐스트 (직렬화 1회 수행 후 전송)
function broadcastToRoom(room, payloadObj, excludeWs = null) {
    if (!room || room.clients.size === 0) return;
    const raw = JSON.stringify(payloadObj);
    room.clients.forEach((client) => {
        if (client !== excludeWs && client.readyState === WebSocket.OPEN) {
            client.send(raw);
        }
    });
}

// 활성 방 시간 진행 (2초마다 1회 경량 동기화)
let tickCounter = 0;
setInterval(() => {
    tickCounter++;
    rooms.forEach((room) => {
        if (room.clients.size === 0) return;
        const prevTime = room.timeOfDay;
        room.timeOfDay = (room.timeOfDay + 0.00045) % 1.0;
        if (room.timeOfDay < prevTime) {
            room.dayCount = (room.dayCount || 1) + 1;
        }
        if (tickCounter % 20 === 0) {
            broadcastToRoom(room, {
                type: 'TIME_SYNC',
                t: Number(room.timeOfDay.toFixed(4)),
                d: room.dayCount
            });
        }
    });
}, 100);

const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
    });
}, 25000);

wss.on('close', () => clearInterval(heartbeatInterval));

function leaveCurrentRoom(ws) {
    if (!ws.roomCode || !ws.playerId) return;
    const room = rooms.get(ws.roomCode);
    if (room) {
        room.clients.delete(ws);
        room.players.delete(ws.playerId);
        broadcastToRoom(room, { type: 'PLAYER_LEAVE', id: ws.playerId }, ws);
        if (room.clients.size === 0) {
            rooms.delete(ws.roomCode);
        }
    }
    ws.roomCode = null;
}

wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    const playerId = 'P_' + Math.random().toString(36).substring(2, 7).toUpperCase();
    ws.playerId = playerId;
    ws.roomCode = null;

    ws.on('message', (rawMessage) => {
        let msg;
        try {
            msg = JSON.parse(rawMessage);
        } catch (err) {
            return;
        }

        if (msg.type === 'JOIN_ROOM') {
            leaveCurrentRoom(ws);
            const room = getOrCreateRoom(msg.roomCode);
            ws.roomCode = room.code;
            room.clients.add(ws);

            const playerObj = {
                id: playerId,
                nickname: (typeof msg.nickname === 'string' && msg.nickname.trim())
                    ? msg.nickname.trim().slice(0, 12)
                    : `생존자_${playerId.slice(2, 6)}`,
                x: 0,
                y: 0.5,
                z: 4,
                yaw: 0
            };
            room.players.set(playerId, playerObj);

            ws.send(JSON.stringify({
                type: 'INIT',
                selfId: playerId,
                roomCode: room.code,
                players: Array.from(room.players.values()),
                worldChanges: Array.from(room.worldChanges.entries()),
                shieldRadius: room.shieldRadius,
                timeOfDay: room.timeOfDay,
                dayCount: room.dayCount || 1,
                raidActive: room.raidActive
            }));

            broadcastToRoom(room, { type: 'PLAYER_JOIN', player: playerObj }, ws);
            return;
        }

        const room = rooms.get(ws.roomCode);
        if (!room) return;
        const p = room.players.get(playerId);
        if (!p) return;

        switch (msg.type) {
            case 'M': // 초경량 이동 패킷 [x, y, z, yaw]
            case 'MOVE': {
                const nx = Array.isArray(msg.d) ? Number(msg.d[0]) : Number(msg.x);
                const ny = Array.isArray(msg.d) ? Number(msg.d[1]) : Number(msg.y);
                const nz = Array.isArray(msg.d) ? Number(msg.d[2]) : Number(msg.z);
                const nyaw = Array.isArray(msg.d) ? Number(msg.d[3]) : Number(msg.yaw);

                p.x = Number.isFinite(nx) ? nx : p.x;
                p.y = Number.isFinite(ny) ? ny : p.y;
                p.z = Number.isFinite(nz) ? nz : p.z;
                p.yaw = Number.isFinite(nyaw) ? nyaw : p.yaw;

                broadcastToRoom(room, {
                    type: 'M',
                    d: [playerId, p.x, p.y, p.z, p.yaw]
                }, ws);
                break;
            }

            case 'BLOCK_PLACE': {
                const bx = Math.round(Number(msg.x));
                const by = Math.round(Number(msg.y));
                const bz = Math.round(Number(msg.z));
                if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) break;
                room.worldChanges.set(`${bx},${by},${bz}`, { action: 'place', type: msg.blockType });
                broadcastToRoom(room, {
                    type: 'BLOCK_PLACE',
                    x: bx, y: by, z: bz,
                    blockType: msg.blockType
                }, ws);
                break;
            }

            case 'BLOCK_BREAK': {
                const bx = Math.round(Number(msg.x));
                const by = Math.round(Number(msg.y));
                const bz = Math.round(Number(msg.z));
                if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) break;
                room.worldChanges.set(`${bx},${by},${bz}`, { action: 'break' });
                broadcastToRoom(room, {
                    type: 'BLOCK_BREAK',
                    x: bx, y: by, z: bz
                }, ws);
                break;
            }

            case 'CAMPFIRE_FEED':
                room.shieldRadius = Math.min(24.0, room.shieldRadius + 0.5);
                broadcastToRoom(room, {
                    type: 'SHIELD_UPDATE',
                    shieldRadius: room.shieldRadius,
                    by: p.nickname
                });
                break;

            case 'RAID_STATE':
                room.raidActive = Boolean(msg.active);
                broadcastToRoom(room, {
                    type: 'RAID_STATE',
                    active: room.raidActive,
                    by: p.nickname
                }, ws);
                break;

            case 'SET_TIME':
                if (typeof msg.t === 'number') {
                    room.timeOfDay = msg.t % 1.0;
                    broadcastToRoom(room, {
                        type: 'TIME_SYNC',
                        t: room.timeOfDay,
                        d: room.dayCount
                    });
                }
                break;

            case 'SWING':
                broadcastToRoom(room, { type: 'PLAYER_SWING', id: playerId }, ws);
                break;

            case 'CHAT':
                if (typeof msg.text === 'string' && msg.text.trim()) {
                    broadcastToRoom(room, {
                        type: 'CHAT',
                        id: playerId,
                        nickname: p.nickname,
                        text: msg.text.trim().slice(0, 120)
                    });
                }
                break;
        }
    });

    ws.on('close', () => leaveCurrentRoom(ws));
});

server.listen(PORT, () => {
    console.log(`🚀 초경량 멀티플레이 서버가 포트 ${PORT}에서 실행 중입니다.`);
});
