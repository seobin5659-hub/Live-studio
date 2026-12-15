/**
 * 마크 생존자 3D - 무한 청크 & 다중 차원(오버월드/네더/엔더) 초경량 멀티플레이 서버 (server.js)
 * 다수 동시 접속 무렉 최적화 (차원별 블록 분리 저장, 초경량 이동 배열 패킷, 무압축 전송)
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

// 실시간 소형 게임 패킷 CPU 부하 제로를 위해 압축 비활성화
const wss = new WebSocket.Server({ server, perMessageDeflate: false });

const rooms = new Map();

function getOrCreateRoom(rawCode) {
    const code = (String(rawCode || 'SURVIVAL').trim().toUpperCase()) || 'SURVIVAL';
    if (!rooms.has(code)) {
        rooms.set(code, {
            code,
            players: new Map(),
            clients: new Set(),
            worldChanges: {
                overworld: new Map(),
                nether: new Map(),
                end: new Map()
            },
            shieldRadius: 6.0,
            timeOfDay: 0.22,
            dayCount: 1,
            raidActive: false
        });
    }
    return rooms.get(code);
}

function broadcastToRoom(room, payloadObj, excludeWs = null, targetDim = null) {
    if (!room || room.clients.size === 0) return;
    const raw = JSON.stringify(payloadObj);
    room.clients.forEach((client) => {
        if (client === excludeWs || client.readyState !== WebSocket.OPEN) return;
        if (targetDim) {
            const cp = room.players.get(client.playerId);
            if (cp && cp.dim !== targetDim) return;
        }
        client.send(raw);
    });
}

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
                dim: 'overworld',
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
                worldChanges: {
                    overworld: Array.from(room.worldChanges.overworld.entries()),
                    nether: Array.from(room.worldChanges.nether.entries()),
                    end: Array.from(room.worldChanges.end.entries())
                },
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
            case 'M': {
                // 초경량 이동 배열: [x, y, z, yaw, dim]
                if (Array.isArray(msg.d)) {
                    const nx = Number(msg.d[0]);
                    const ny = Number(msg.d[1]);
                    const nz = Number(msg.d[2]);
                    const nyaw = Number(msg.d[3]);
                    if (Number.isFinite(nx)) p.x = nx;
                    if (Number.isFinite(ny)) p.y = ny;
                    if (Number.isFinite(nz)) p.z = nz;
                    if (Number.isFinite(nyaw)) p.yaw = nyaw;
                    if (typeof msg.d[4] === 'string') p.dim = msg.d[4];
                }
                // 같은 차원에 있는 플레이어들에게만 전송 (네트워크 대역폭 대폭 절감)
                broadcastToRoom(room, {
                    type: 'M',
                    d: [playerId, p.x, p.y, p.z, p.yaw, p.dim]
                }, ws, p.dim);
                break;
            }

            case 'DIM_CHANGE': {
                const validDims = ['overworld', 'nether', 'end'];
                if (validDims.includes(msg.dim)) {
                    p.dim = msg.dim;
                    p.x = Number(msg.x) || 0;
                    p.y = Number(msg.y) || 1.5;
                    p.z = Number(msg.z) || 4;
                    broadcastToRoom(room, {
                        type: 'PLAYER_DIM',
                        id: playerId,
                        nickname: p.nickname,
                        dim: p.dim,
                        x: p.x, y: p.y, z: p.z
                    }, ws);
                }
                break;
            }

            case 'BLOCK_PLACE': {
                const dim = room.worldChanges[msg.dim] ? msg.dim : p.dim;
                const bx = Math.round(Number(msg.x));
                const by = Math.round(Number(msg.y));
                const bz = Math.round(Number(msg.z));
                if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) break;
                const dimMap = room.worldChanges[dim];
                if (dimMap.size > 25000) {
                    const firstKey = dimMap.keys().next().value;
                    dimMap.delete(firstKey);
                }
                dimMap.set(`${bx},${by},${bz}`, { action: 'place', type: msg.blockType });
                broadcastToRoom(room, {
                    type: 'BLOCK_PLACE',
                    dim,
                    x: bx, y: by, z: bz,
                    blockType: msg.blockType
                }, ws, dim);
                break;
            }

            case 'BLOCK_BREAK': {
                const dim = room.worldChanges[msg.dim] ? msg.dim : p.dim;
                const bx = Math.round(Number(msg.x));
                const by = Math.round(Number(msg.y));
                const bz = Math.round(Number(msg.z));
                if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) break;
                const dimMap = room.worldChanges[dim];
                if (dimMap.size > 25000) {
                    const firstKey = dimMap.keys().next().value;
                    dimMap.delete(firstKey);
                }
                dimMap.set(`${bx},${by},${bz}`, { action: 'break' });
                broadcastToRoom(room, {
                    type: 'BLOCK_BREAK',
                    dim,
                    x: bx, y: by, z: bz
                }, ws, dim);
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
                broadcastToRoom(room, { type: 'PLAYER_SWING', id: playerId }, ws, p.dim);
                break;

            case 'CHAT':
                if (typeof msg.text === 'string' && msg.text.trim()) {
                    broadcastToRoom(room, {
                        type: 'CHAT',
                        id: playerId,
                        nickname: p.nickname,
                        dim: p.dim,
                        text: msg.text.trim().slice(0, 120)
                    });
                }
                break;
        }
    });

    ws.on('close', () => leaveCurrentRoom(ws));
});

server.listen(PORT, () => {
    console.log(`🚀 무한 청크 · 다중 차원 멀티플레이 서버가 포트 ${PORT}에서 실행 중입니다.`);
});
