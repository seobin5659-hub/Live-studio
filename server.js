const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// JSON 및 URL-encoded 요청 본문 파싱 미들웨어
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 현재 디렉토리의 정적 파일 제공
app.use(express.static(__dirname));

// 기본 루트 경로 접속 시 index.html 반환
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// GET 요청 테스트용 API 엔드포인트
app.get('/api/hello', (req, res) => {
  res.json({ message: '서버와 성공적으로 연결되었습니다!' });
});

// POST 요청 테스트용 API 엔드포인트
app.post('/api/echo', (req, res) => {
  const { text } = req.body;
  res.json({ received: text });
});

// 서버 실행
app.listen(PORT, () => {
  console.log(`서버가 http://localhost:${PORT} 에서 실행 중입니다.`);
});
