const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// 모드별 랜덤 매칭 대기열
const queues = {
  gomoku: [],
  alkkagi: []
};

// 활성 게임 방 목록
const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

// 오목 5목 승리 판정 (-7 ~ 7 좌표계)
function checkGomokuWin(board, x, y, color) {
  const dirs = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1]
  ];
  for (const [dx, dy] of dirs) {
    let count = 1;
    let nx = x + dx, ny = y + dy;
    while (board[`${nx},${ny}`] === color) {
      count++;
      nx += dx;
      ny += dy;
    }
    nx = x - dx;
    ny = y - dy;
    while (board[`${nx},${ny}`] === color) {
      count++;
      nx -= dx;
      ny -= dy;
    }
    if (count >= 5) return true;
  }
  return false;
}

// 알까기 초기 돌 배치 생성
function createInitialAlkkagiStones() {
  const stones = [];
  const xs = [-4, -2, 0, 2, 4];
  xs.forEach((x, idx) => {
    // 흑돌 (아래쪽 y = -5)
    stones.push({ id: `B_${idx}`, color: 'B', x, y: -5, alive: true });
    // 백돌 (위쪽 y = 5)
    stones.push({ id: `W_${idx}`, color: 'W', x, y: 5, alive: true });
  });
  return stones;
}

io.on('connection', (socket) => {
  // 랜덤 매칭 요청
  socket.on('joinRandom', ({ mode, profile }) => {
    leaveCurrentRoom(socket);
    const gameMode = mode === 'alkkagi' ? 'alkkagi' : 'gomoku';
    const queue = queues[gameMode];

    // 이미 대기열에 있으면 중복 방지
    if (queue.some((item) => item.socket.id === socket.id)) return;

    if (queue.length > 0) {
      const opponent = queue.shift();
      if (!opponent.socket.connected) {
        queue.push({ socket, profile });
        socket.emit('waitingRandom', { mode: gameMode });
        return;
      }

      const roomCode = generateRoomCode();
      const room = createRoom(roomCode, gameMode, opponent.socket, opponent.profile);
      joinSecondPlayer(room, socket, profile);
    } else {
      queue.push({ socket, profile });
      socket.emit('waitingRandom', { mode: gameMode });
    }
  });

  socket.on('cancelRandom', () => {
    queues.gomoku = queues.gomoku.filter((item) => item.socket.id !== socket.id);
    queues.alkkagi = queues.alkkagi.filter((item) => item.socket.id !== socket.id);
  });

  // 친구 대전 방 생성
  socket.on('createFriendRoom', ({ mode, profile }) => {
    leaveCurrentRoom(socket);
    const gameMode = mode === 'alkkagi' ? 'alkkagi' : 'gomoku';
    const roomCode = generateRoomCode();
    createRoom(roomCode, gameMode, socket, profile);
    socket.emit('friendRoomCreated', { roomCode, mode: gameMode });
  });

  // 친구 대전 방 입장
  socket.on('joinFriendRoom', ({ roomCode, profile }) => {
    leaveCurrentRoom(socket);
    const code = (roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      socket.emit('roomError', '존재하지 않는 방 코드입니다.');
      return;
    }
    if (room.players.length >= 2) {
      socket.emit('roomError', '이미 인원이 가득 찬 방입니다.');
      return;
    }
    joinSecondPlayer(room, socket, profile);
  });

  // 프로필/스킨 변경 실시간 동기화
  socket.on('updateProfile', (profile) => {
    const room = getRoomBySocket(socket.id);
    if (!room) return;
    const player = room.players.find((p) => p.id === socket.id);
    if (player) {
      player.profile = profile;
      io.to(room.code).emit('playersUpdated', room.players);
    }
  });

  // 오목 좌표 착수
  socket.on('placeGomoku', ({ x, y }) => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.mode !== 'gomoku' || room.finished) return;

    const player = room.players.find((p) => p.id === socket.id);
    if (!player || player.color !== room.turn) return;

    const ix = Number(x);
    const iy = Number(y);
    if (!Number.isInteger(ix) || !Number.isInteger(iy) || ix < -7 || ix > 7 || iy < -7 || iy > 7) {
      socket.emit('moveError', '좌표는 -7부터 7 사이의 정수여야 합니다.');
      return;
    }

    const key = `${ix},${iy}`;
    if (room.board[key]) {
      socket.emit('moveError', `(${ix}, ${iy})에는 이미 돌이 놓여 있습니다.`);
      return;
    }

    room.board[key] = player.color;
    room.history.push({ x: ix, y: iy, color: player.color });

    if (checkGomokuWin(room.board, ix, iy, player.color)) {
      room.finished = true;
      io.to(room.code).emit('gomokuMoved', {
        x: ix,
        y: iy,
        color: player.color,
        nextTurn: null,
        winner: player.color,
        reason: `${player.profile.name}님이 (${ix}, ${iy})에서 오목을 완성했습니다!`
      });
    } else if (room.history.length >= 225) {
      room.finished = true;
      io.to(room.code).emit('gomokuMoved', {
        x: ix,
        y: iy,
        color: player.color,
        nextTurn: null,
        winner: 'DRAW',
        reason: '모든 좌표가 가득 차 무승부가 되었습니다!'
      });
    } else {
      room.turn = room.turn === 'B' ? 'W' : 'B';
      io.to(room.code).emit('gomokuMoved', {
        x: ix,
        y: iy,
        color: player.color,
        nextTurn: room.turn,
        winner: null
      });
    }
  });

  // 알까기 발사 명령 전송 (양쪽 클라이언트에서 동일 물리 시뮬레이션 실행)
  socket.on('shootAlkkagi', ({ stoneId, angle, power }) => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.mode !== 'alkkagi' || room.finished) return;

    const player = room.players.find((p) => p.id === socket.id);
    if (!player || player.color !== room.turn) return;

    const stone = room.stones.find((s) => s.id === stoneId && s.alive && s.color === player.color);
    if (!stone) {
      socket.emit('moveError', '선택한 내 돌을 찾을 수 없습니다.');
      return;
    }

    const cleanAngle = Number(angle) || 0;
    const cleanPower = Math.max(1, Math.min(100, Number(power) || 50));

    io.to(room.code).emit('alkkagiShot', {
      stoneId,
      angle: cleanAngle,
      power: cleanPower,
      shooterColor: player.color
    });
  });

  // 알까기 물리 시뮬레이션 종료 후 결과 반영
  socket.on('alkkagiSimResult', ({ stones }) => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.mode !== 'alkkagi' || room.finished) return;

    const player = room.players.find((p) => p.id === socket.id);
    if (!player || player.color !== room.turn) return;

    room.stones = stones;
    const blackAlive = stones.filter((s) => s.color === 'B' && s.alive).length;
    const whiteAlive = stones.filter((s) => s.color === 'W' && s.alive).length;

    if (blackAlive === 0 || whiteAlive === 0) {
      room.finished = true;
      let winner = 'DRAW';
      let reason = '양쪽 돌이 모두 밖으로 나가 무승부입니다!';
      if (blackAlive > 0 && whiteAlive === 0) {
        winner = 'B';
        reason = '흑돌이 백돌을 좌표평면 밖으로 모두 밀어냈습니다!';
      } else if (whiteAlive > 0 && blackAlive === 0) {
        winner = 'W';
        reason = '백돌이 흑돌을 좌표평면 밖으로 모두 밀어냈습니다!';
      }
      io.to(room.code).emit('alkkagiTurnEnd', {
        stones: room.stones,
        nextTurn: null,
        winner,
        reason
      });
    } else {
      room.turn = room.turn === 'B' ? 'W' : 'B';
      io.to(room.code).emit('alkkagiTurnEnd', {
        stones: room.stones,
        nextTurn: room.turn,
        winner: null
      });
    }
  });

  // 재대결 요청
  socket.on('requestRematch', () => {
    const room = getRoomBySocket(socket.id);
    if (!room || room.players.length < 2) return;

    room.rematchVotes.add(socket.id);
    io.to(room.code).emit('rematchStatus', { count: room.rematchVotes.size });

    if (room.rematchVotes.size >= 2) {
      room.rematchVotes.clear();
      room.finished = false;
      room.turn = 'B';
      room.board = {};
      room.history = [];
      room.stones = createInitialAlkkagiStones();

      // 흑/백 교대
      room.players.forEach((p) => {
        p.color = p.color === 'B' ? 'W' : 'B';
      });

      io.to(room.code).emit('gameStart', {
        roomCode: room.code,
        mode: room.mode,
        players: room.players,
        turn: room.turn,
        stones: room.stones
      });
    }
  });

  socket.on('disconnect', () => {
    queues.gomoku = queues.gomoku.filter((item) => item.socket.id !== socket.id);
    queues.alkkagi = queues.alkkagi.filter((item) => item.socket.id !== socket.id);
    leaveCurrentRoom(socket);
  });
});

function createRoom(code, mode, hostSocket, hostProfile) {
  const room = {
    code,
    mode,
    players: [{ id: hostSocket.id, color: 'B', profile: hostProfile }],
    turn: 'B',
    board: {},
    history: [],
    stones: createInitialAlkkagiStones(),
    finished: false,
    rematchVotes: new Set()
  };
  rooms.set(code, room);
  hostSocket.join(code);
  return room;
}

function joinSecondPlayer(room, guestSocket, guestProfile) {
  room.players.push({ id: guestSocket.id, color: 'W', profile: guestProfile });
  guestSocket.join(room.code);

  io.to(room.code).emit('gameStart', {
    roomCode: room.code,
    mode: room.mode,
    players: room.players,
    turn: room.turn,
    stones: room.stones
  });
}

function getRoomBySocket(socketId) {
  for (const room of rooms.values()) {
    if (room.players.some((p) => p.id === socketId)) {
      return room;
    }
  }
  return null;
}

function leaveCurrentRoom(socket) {
  const room = getRoomBySocket(socket.id);
  if (!room) return;
  socket.leave(room.code);
  socket.to(room.code).emit('opponentLeft', '상대방이 방을 나갔습니다.');
  rooms.delete(room.code);
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`좌표평면 오목 & 알까기 서버가 http://localhost:${PORT} 에서 실행 중입니다.`);
});
