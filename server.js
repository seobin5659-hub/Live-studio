const express = require('express'); // ⬅️ 이 부분이 express여야 합니다!
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// 모둠방별 데이터 저장소
const rooms = {};

io.on('connection', (socket) => {
  console.log('사용자 접속:', socket.id);

  // 모둠방 입장
  socket.on('join-room', (roomCode) => {
    socket.join(roomCode);
    console.log(`방 입장: ${roomCode}`);
    
    if (rooms[roomCode]) {
      socket.emit('load-data', rooms[roomCode]);
    }
  });

  // 데이터 업데이트
  socket.on('update-data', ({ roomCode, data }) => {
    rooms[roomCode] = data;
    socket.to(roomCode).emit('load-data', data);
  });

  // 실시간 드로잉 공유
  socket.on('drawing', ({ roomCode, drawData }) => {
    socket.to(roomCode).emit('drawing', drawData);
  });

  socket.on('disconnect', () => {
    console.log('사용자 퇴장:', socket.id);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`서버가 포트 ${PORT}에서 실행 중입니다.`);
});
