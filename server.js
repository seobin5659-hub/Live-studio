// 실행 방법:
// 1. npm install
// 2. node server.js (또는 Render에서 자동 실행)
// ※ GitHub 저장소에 server.js, package.json, survival_game.html 파일을 함께 넣어주세요!
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 8080;

// HTTP / HTTPS 요청 처리: 브라우저로 접속 시 survival_game.html 게임 화면을 바로 띄워줌
const server = http.createServer((req, res) => {
    if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('OK');
        return;
    }

    const htmlPath = path.join(__dirname, 'survival_game.html');
    if (fs.existsSync(htmlPath)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(htmlPath).pipe(res);
        return;
    }

    // 만약 survival_game.html이 아직 같은 폴더에 없을 경우 상태 페이지 표시
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`
        <!DOCTYPE html>
        <html lang="ko">
        <head><meta charset="UTF-8"><title>야생의 밤 멀티플레이 서버</title></head>
        <body style="background:#090d16;color:#f8fafc;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;">
            <div style="background:#1e293b;padding:28px 36px;border-radius:20px;border:1px solid #334155;">
                <h1 style="color:#fbbf24;margin-top:0;">🔥 야생의 밤 HTTP + WebSocket 서버 가동 중!</h1>
                <p style="color:#cbd5e1;">GitHub 저장소 루트에 <b>survival_game.html</b> 파일을 함께 업로드하면 이 주소로 바로 게임이 열립니다.</p>
            </div>
        </body>
        </html>
    `);
});

const wss = new WebSocketServer({ server });

const rooms = new Map();
let nextId = 1;

function getOrCreateRoom(roomCode, requestedSeed, roomTitle, gameMode) {
    const code = (roomCode || 'PUBLIC').toUpperCase().slice(0, 16);
    if (!rooms.has(code)) {
        rooms.set(code, {
            code,
            title: (roomTitle || `${code} 야생 월드`).slice(0, 28),
            mode: gameMode || 'normal',
            seed: Number(requestedSeed) || Math.floor(Math.random() * 999999) + 1,
            hostId: null,
            clients: new Map()
        });
    }
    return rooms.get(code);
}

function getRoomListPayload() {
    const list = [];
    for (const room of rooms.values()) {
        if (room.clients.size === 0) continue;
        const hostEntry = room.clients.get(room.hostId);
        list.push({
            code: room.code,
            title: room.title,
            mode: room.mode,
            hostName: hostEntry ? hostEntry.state.name : '방장',
            count: room.clients.size
        });
    }
    return { type: 'room_list', rooms: list };
}

function getGlobalRankings() {
    const all = [];
    for (const room of rooms.values()) {
        for (const entry of room.clients.values()) {
            all.push({
                name: entry.state.name,
                room: room.code,
                roomTitle: room.title,
                day: entry.state.day || 1,
                kills: entry.state.kills || 0,
                survivalTime: entry.state.survivalTime || 0
            });
        }
    }
    all.sort((a, b) => b.survivalTime - a.survivalTime);
    return all.slice(0, 10);
}

wss.on('connection', (ws) => {
    const id = `player_${nextId++}`;
    let currentRoom = null;

    ws.on('message', (raw) => {
        try {
            const msg = JSON.parse(raw.toString());

            if (msg.type === 'list_rooms') {
                ws.send(JSON.stringify(getRoomListPayload()));
                return;
            }

            if (msg.type === 'join') {
                const room = getOrCreateRoom(msg.room, msg.seed, msg.title, msg.mode);
                currentRoom = room;

                const becomeHost = room.clients.size === 0 || (Boolean(msg.isHost) && !room.hostId);
                if (becomeHost) {
                    room.hostId = id;
                    if (msg.seed) room.seed = Number(msg.seed);
                    if (msg.title) room.title = String(msg.title).slice(0, 28);
                    if (msg.mode) room.mode = String(msg.mode);
                }

                const playerState = {
                    id,
                    name: (typeof msg.name === 'string' && msg.name.trim()) ? msg.name.trim().slice(0, 16) : `모험가_${id.split('_')[1]}`,
                    isHost: room.hostId === id,
                    x: 0,
                    y: 0,
                    angle: 0,
                    hp: 100,
                    maxHp: 100,
                    day: 1,
                    kills: 0,
                    survivalTime: 0,
                    weaponId: 'std_wood_sword',
                    hat: 'hat_none',
                    outfit: 'outfit_amber',
                    wskin: 'wskin_default',
                    swing: false
                };

                room.clients.set(id, { ws, state: playerState });
                console.log(`[+] 방 [${room.code}] 접속: ${playerState.name} (${playerState.isHost ? '👑 방장' : '참가자'})`);

                ws.send(JSON.stringify({
                    type: 'room_info',
                    room: room.code,
                    mode: room.mode,
                    isHost: playerState.isHost,
                    seed: room.seed
                }));
            } else if (msg.type === 'update' && currentRoom) {
                const entry = currentRoom.clients.get(id);
                if (!entry) return;
                const p = entry.state;
                p.isHost = currentRoom.hostId === id;
                p.x = Number(msg.x) || 0;
                p.y = Number(msg.y) || 0;
                p.angle = Number(msg.angle) || 0;
                p.hp = Number(msg.hp) || 100;
                p.maxHp = Number(msg.maxHp) || 100;
                p.day = Number(msg.day) || 1;
                p.kills = Number(msg.kills) || 0;
                p.survivalTime = Number(msg.survivalTime) || 0;
                p.weaponId = msg.weaponId || null;
                p.hat = msg.hat || 'hat_none';
                p.outfit = msg.outfit || 'outfit_amber';
                p.wskin = msg.wskin || 'wskin_default';
                p.swing = Boolean(msg.swing);
            } else if (msg.type === 'host_cmd' && currentRoom) {
                if (currentRoom.hostId === id) {
                    for (const [pid, entry] of currentRoom.clients.entries()) {
                        if (pid !== id && entry.ws.readyState === WebSocket.OPEN) {
                            entry.ws.send(JSON.stringify({ type: 'host_cmd', cmd: msg.cmd }));
                        }
                    }
                }
            }
        } catch (err) {}
    });

    ws.on('close', () => {
        if (!currentRoom) return;
        currentRoom.clients.delete(id);
        console.log(`[-] 방 [${currentRoom.code}] 퇴장: ${id}`);

        if (currentRoom.clients.size === 0) {
            rooms.delete(currentRoom.code);
        } else if (currentRoom.hostId === id) {
            const [nextHostId, nextEntry] = currentRoom.clients.entries().next().value;
            currentRoom.hostId = nextHostId;
            nextEntry.state.isHost = true;
            if (nextEntry.ws.readyState === WebSocket.OPEN) {
                nextEntry.ws.send(JSON.stringify({
                    type: 'room_info',
                    room: currentRoom.code,
                    mode: currentRoom.mode,
                    isHost: true,
                    seed: currentRoom.seed
                }));
            }
        }
    });
});

// 20Hz 주기로 각 방별 플레이어 상태 및 전체 생존 순위 동기화
setInterval(() => {
    const rankings = getGlobalRankings();
    for (const room of rooms.values()) {
        if (room.clients.size === 0) continue;
        const list = Array.from(room.clients.values()).map(c => c.state);

        for (const [pid, entry] of room.clients.entries()) {
            if (entry.ws.readyState === WebSocket.OPEN) {
                entry.ws.send(JSON.stringify({
                    type: 'state',
                    selfId: pid,
                    players: list,
                    rankings
                }));
            }
        }
    }
}, 50);

server.listen(PORT, () => {
    console.log(`🔥 야생의 밤 HTTP + WebSocket 서버 실행 중: 포트 ${PORT}`);
});
