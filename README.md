# ChessHack

> **⚠️ WARNING: This project is for educational purposes ONLY.**

This is a Chrome extension that demonstrates how a browser extension could integrate the Stockfish chess engine into chess.com to analyze and suggest the best move in real-time.

## Features

- Injects Stockfish WASM engine directly into chess.com pages
- Reads the board state via DOM parsing (no API dependency)
- Highlights the best move on the board with score overlay
- Anti-detection countermeasures (console sanitization, DOM mutation monitoring)
- Optional auto-play mode

## How it works

1. The extension loads Stockfish (`stockfish.js`) as a Web Worker
2. Every ~600ms it parses the chess.com DOM to construct a FEN string
3. The FEN is sent to Stockfish for analysis at a configurable depth (3-6)
4. The best move is highlighted on the board with red overlays
5. Randomized timing and noise are added to simulate human behavior

## Disclaimer

This software is provided for **educational and research purposes only**. Using this extension on chess.com violates their Terms of Service. The authors are not responsible for any misuse of this code.
