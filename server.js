const express = require('http');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*", // 모든 곳에서 접속 허용 (GitHub Pages 포함)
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
    
    // 기존 데이터가 있다면 전송
    if (rooms[roomCode]) {
      socket.emit('load-data', rooms[roomCode]);
    }
  });

  // 데이터 업데이트 (통계 데이터 변경 시)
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
