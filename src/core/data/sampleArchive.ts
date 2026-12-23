/**
 * Offline Web — Initial Curated Digital Archive Dataset
 * Inspired by Obelisk: Clean, authentic, diverse categories with full manifests.
 */

import { ArchiveItem } from '../types/archive';

export const INITIAL_ARCHIVE_ITEMS: ArchiveItem[] = [
  // 1. Web Article: Local-First Software
  {
    id: 'art-local-first-001',
    title: 'Local-First Software: You own your data, in spite of the cloud',
    category: 'web',
    subCategory: 'article',
    summary:
      'Foundational research paper by Ink & Switch proposing local-first software: fast response times, multi-device sync, offline-first reliability, and user agency over digital belongings.',
    source: {
      sourceType: 'url',
      originalUrl: 'https://www.inkandswitch.com/local-first/',
      domain: 'inkandswitch.com',
      author: 'Martin Kleppmann, Adam Wiggins, Peter van Hardenberg, Mark McGranaghan',
      license: 'CC BY-NC 4.0',
      importedAt: '2026-10-14T10:15:00Z',
    },
    content: {
      entrypoint: 'index.html',
      sizeBytes: 842000,
      sha256: '9f83c1264c8d8b137b2d56a7356c361922c15989182390234b6e5e89a548234a',
      rawText:
        'Local-first software principles: No spinners, your work is always available on all devices, the network is optional, seamless collaboration with CRDTs, privacy by default, longevity and user data autonomy.',
      htmlEmbedContent: `
        <article class="prose max-w-none text-slate-800 dark:text-slate-200">
          <h1 class="text-2xl font-bold mb-4">Local-First Software: You own your data</h1>
          <p class="text-sm text-slate-500 mb-6">Ink & Switch Research Collective · Published 2019 · 18 min read</p>
          <div class="space-y-4 leading-relaxed">
            <p>Cloud applications offer great collaboration, but take away ownership and offline capability. Local-first software prioritizes local storage on user devices as the primary source of truth.</p>
            <h2 class="text-lg font-semibold mt-6 mb-2">Seven Ideals of Local-First</h2>
            <ol class="list-decimal pl-6 space-y-2">
              <li><strong>No spinners:</strong> All interactions respond locally in milliseconds.</li>
              <li><strong>Multi-device:</strong> Cross-device syncing happens peer-to-peer or via untrusted servers.</li>
              <li><strong>Network is optional:</strong> Flight, cabin, or blackout: full functionality continues.</li>
              <li><strong>Collaboration:</strong> Automatic conflict resolution using CRDTs.</li>
              <li><strong>Longevity:</strong> If the company dies, your archive and software continue working for decades.</li>
            </ol>
          </div>
        </article>
      `,
    },
    metadata: {
      tags: ['local-first', 'crdt', 'distributed-systems', 'architecture', 'offline-web'],
      isFavorite: true,
      notes: 'Essential reading for the architecture of Offline Web.',
    },
    relations: [
      {
        targetId: 'wiki-distributed-002',
        targetTitle: 'Distributed Systems & CRDTs',
        relationType: 'wiki_link',
        label: 'Theory Foundation',
      },
    ],
    createdAt: '2026-10-14T10:15:00Z',
    updatedAt: '2026-11-01T08:20:00Z',
  },

  // 2. Wiki Page: Distributed Systems & CRDTs
  {
    id: 'wiki-distributed-002',
    title: 'Distributed Systems & Conflict-Free Replicated Data Types',
    category: 'web',
    subCategory: 'wiki',
    summary:
      'Technical encyclopedic reference covering state-based vs operation-based CRDTs, Lamport timestamps, vector clocks, and offline synchronization topology.',
    source: {
      sourceType: 'xml_dump',
      originalUrl: 'https://en.wikipedia.org/wiki/Conflict-free_replicated_data_type',
      domain: 'wikipedia.org',
      author: 'Wikipedia Contributors',
      license: 'CC BY-SA 4.0',
      importedAt: '2026-10-18T14:40:00Z',
    },
    content: {
      entrypoint: 'index.html',
      sizeBytes: 512000,
      sha256: '4a1b8c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b',
      rawText:
        'A conflict-free replicated data type (CRDT) is a mathematical data structure that replicates across multiple nodes without requiring centralized consensus protocols like Paxos or Raft.',
      htmlEmbedContent: `
        <div class="prose max-w-none text-slate-800 dark:text-slate-200">
          <h1 class="text-2xl font-bold mb-2">Conflict-Free Replicated Data Types (CRDT)</h1>
          <p class="text-xs text-slate-500 mb-4">Wiki Archive · MediaWiki Revision #1049281 · CC BY-SA 4.0</p>
          <p class="mb-4">In distributed computing, a CRDT is a data type that can be replicated across multiple computers in a network, where the replicas can be updated concurrently and independently without coordinating between the replicas.</p>
          <div class="p-4 bg-slate-100 dark:bg-slate-800/60 rounded-lg mb-4 text-sm font-mono">
            CvRDT (State-based) ⇄ merge(s1, s2) = s1 ⊔ s2 (Semilattice)<br/>
            CmRDT (Operation-based) ⇄ Commutative update streams
          </div>
          <p class="text-sm">Referenced by [[Local-First Software]] and [[MediaWiki Architecture]].</p>
        </div>
      `,
    },
    metadata: {
      tags: ['crdt', 'distributed-systems', 'wiki', 'computer-science'],
      isFavorite: false,
    },
    relations: [
      {
        targetId: 'art-local-first-001',
        targetTitle: 'Local-First Software',
        relationType: 'wiki_link',
        label: 'Applied in',
      },
      {
        targetId: 'wiki-mediawiki-003',
        targetTitle: 'MediaWiki Architecture',
        relationType: 'wiki_link',
        label: 'Wiki Ecosystem',
      },
    ],
    createdAt: '2026-10-18T14:40:00Z',
    updatedAt: '2026-10-18T14:40:00Z',
  },

  // 3. Wiki Page: MediaWiki Architecture
  {
    id: 'wiki-mediawiki-003',
    title: 'MediaWiki Engine Architecture & Dump Format Specifications',
    category: 'web',
    subCategory: 'wiki',
    summary:
      'Internal engineering architecture of MediaWiki: Wikitext parser, page revision tables, XML export schema format 0.11, and image metadata mapping.',
    source: {
      sourceType: 'xml_dump',
      originalUrl: 'https://www.mediawiki.org/wiki/Manual:Database_layout',
      domain: 'mediawiki.org',
      author: 'MediaWiki Core Architecture Group',
      license: 'GPL-2.0-or-later',
      importedAt: '2026-10-22T09:12:00Z',
    },
    content: {
      entrypoint: 'index.html',
      sizeBytes: 1120000,
      sha256: '7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d',
      rawText:
        'MediaWiki database layout, page title normalization, revision text storage, category links, and XML dump streams for full and incremental archive exports.',
    },
    metadata: {
      tags: ['wiki', 'mediawiki', 'xml-dump', 'database', 'parsers'],
      isFavorite: true,
    },
    relations: [
      {
        targetId: 'wiki-distributed-002',
        targetTitle: 'Distributed Systems & CRDTs',
        relationType: 'wiki_link',
      },
    ],
    createdAt: '2026-10-22T09:12:00Z',
    updatedAt: '2026-10-22T09:12:00Z',
  },

  // 4. Media: Brutalist Library Architecture Photography
  {
    id: 'med-photo-004',
    title: 'Brutalist Concrete Library Vaults & Reading Sanctuaries',
    category: 'media',
    subCategory: 'photo',
    summary:
      'High-resolution archival photograph documenting raw architectural geometry, soft diffused skylight, and geometric concrete balconies of the Central Archival Vault.',
    source: {
      sourceType: 'url',
      originalUrl: 'https://unsplash.com/photos/archival-concrete-library',
      domain: 'unsplash.com',
      author: 'Marcus Vance',
      license: 'Unsplash Commercial & Archival License (CC0 Equivalent)',
      importedAt: '2026-10-25T16:00:00Z',
    },
    content: {
      entrypoint: 'index.html',
      sizeBytes: 1420,
      sha256: 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2',
      rawText:
        'Brutalist Concrete Library Vaults & Reading Sanctuaries — Architectural photography reference (Marcus Vance, Unsplash License).',
      htmlEmbedContent: `<div style="padding:16px;background:#0f172a;color:#e2e8f0;font-family:sans-serif;border-radius:8px;">
        <svg viewBox="0 0 400 180" style="width:100%;height:140px;display:block;border-radius:6px;background:#1e293b;">
          <rect x="30" y="25" width="75" height="130" fill="#334155"/>
          <rect x="115" y="15" width="90" height="140" fill="#475569"/>
          <rect x="215" y="35" width="70" height="120" fill="#334155"/>
          <rect x="295" y="20" width="75" height="135" fill="#1e293b" stroke="#64748b" stroke-width="2"/>
          <line x1="20" y1="155" x2="380" y2="155" stroke="#94a3b8" stroke-width="2"/>
        </svg>
        <p style="margin:10px 0 0;font-size:12px;color:#94a3b8;">Brutalist Concrete Library Vaults · Marcus Vance · CC0/Unsplash Reference</p>
      </div>`,
    },
    metadata: {
      tags: ['photography', 'architecture', 'brutalism', 'library', 'monochrome'],
      isFavorite: true,
    },
    relations: [],
    createdAt: '2026-10-25T16:00:00Z',
    updatedAt: '2026-10-25T16:00:00Z',
  },

  // 5. Media: Pixel Art Cyberpunk Sprawl
  {
    id: 'med-pixel-005',
    title: '16-Bit Cyberpunk Sprawling Megacity Sprite Matrix',
    category: 'media',
    subCategory: 'pixel_art',
    summary:
      'Curated pixel art asset pack containing isometric architectural tiles, retro CRT neon signs, and animated atmospheric rain layers for game development.',
    source: {
      sourceType: 'archive_zip',
      author: 'Kaelen Pixels',
      license: 'Creative Commons Zero (CC0 1.0)',
      importedAt: '2026-10-29T11:20:00Z',
    },
    content: {
      entrypoint: 'tileset.png',
      sizeBytes: 1820000,
      sha256: 'c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3',
    },
    metadata: {
      tags: ['pixel_art', 'game_assets', 'sprites', 'retro', 'tileset'],
      isFavorite: false,
    },
    relations: [
      {
        targetId: 'game-asteroids-007',
        targetTitle: 'Retro Vector Asteroids Arcade',
        relationType: 'collection_item',
        label: 'Asset Pack',
      },
    ],
    createdAt: '2026-10-29T11:20:00Z',
    updatedAt: '2026-10-29T11:20:00Z',
  },

  // 6. Software: Obsidian Desktop
  {
    id: 'soft-obsidian-006',
    title: 'Obsidian Knowledge Base & Markdown Graph Environment',
    category: 'software',
    subCategory: 'program',
    summary:
      'A powerful and extensible local-first knowledge base that works on your local folder of plain text Markdown files with dynamic interactive Graph View.',
    source: {
      sourceType: 'url',
      originalUrl: 'https://obsidian.md',
      domain: 'obsidian.md',
      author: 'Dynalist Inc.',
      license: 'Freeware / Proprietary Personal Use',
      importedAt: '2026-10-10T14:30:00Z',
    },
    content: {
      entrypoint: 'Obsidian-1.7.4.AppImage',
      sizeBytes: 89400000,
      sha256: 'd3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4',
    },
    metadata: {
      tags: ['markdown', 'knowledge-graph', 'offline-tools', 'productivity'],
      version: '1.7.4',
      upstreamUrl: 'https://github.com/obsidianmd/obsidian-releases/releases',
      systemRequirements: 'Linux x86_64, Windows 10/11, macOS 11+',
      isFavorite: true,
      notes: 'Monitored by Update Watcher. Checks GitHub releases automatically.',
    },
    relations: [
      {
        targetId: 'art-local-first-001',
        targetTitle: 'Local-First Software',
        relationType: 'shared_source',
        label: 'Philosophy Alignment',
      },
    ],
    createdAt: '2026-10-10T14:30:00Z',
    updatedAt: '2026-11-04T12:00:00Z',
  },

  // 7. Web Game: Retro Vector Asteroids (HTML5 Canvas - Playable!)
  {
    id: 'game-asteroids-007',
    title: 'Retro Vector Asteroids Arcade (HTML5 Canvas)',
    category: 'software',
    subCategory: 'web_game',
    summary:
      'Fully playable offline retro vector arcade game running on HTML5 Canvas. Rotate your triangular starship, thrust through deep space, shoot asteroids, and avoid collisions.',
    source: {
      sourceType: 'archive_zip',
      author: 'Offline Web Arcade Laboratory',
      license: 'MIT License',
      importedAt: '2026-11-01T12:00:00Z',
    },
    content: {
      entrypoint: 'index.html',
      sizeBytes: 64200,
      sha256: 'e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5',
      gameTechnology: 'canvas',
      htmlEmbedContent: `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body, html { margin:0; padding:0; width:100%; height:100%; overflow:hidden; background:#080b11; font-family:monospace; }
    canvas { display:block; width:100%; height:100%; }
    #hud { position:absolute; top:12px; left:16px; color:#38bdf8; font-size:14px; pointer-events:none; }
  </style>
</head>
<body>
  <div id="hud">SCORE: <span id="sc">0</span> | LIVES: <span id="lv">3</span> | ARROWS: Rotate/Thrust | SPACE: Fire</div>
  <canvas id="c"></canvas>
  <script>
    const canvas = document.getElementById('c');
    const ctx = canvas.getContext('2d');
    let W = canvas.width = window.innerWidth;
    let H = canvas.height = window.innerHeight;
    window.onresize = () => { W = canvas.width = window.innerWidth; H = canvas.height = window.innerHeight; };

    let score = 0, lives = 3;
    const ship = { x: W/2, y: H/2, r: 10, a: 0, rot: 0, thrust: false, xv: 0, yv: 0 };
    const bullets = [];
    const roids = [];

    function spawnRoid(x, y, r) {
      roids.push({
        x: x ?? Math.random() * W,
        y: y ?? Math.random() * H,
        r: r ?? 30,
        xv: (Math.random() - 0.5) * 2,
        yv: (Math.random() - 0.5) * 2
      });
    }
    for(let i=0; i<6; i++) spawnRoid();

    const keys = {};
    window.addEventListener('keydown', e => {
      keys[e.code] = true;
      if(e.code === 'Space') {
        bullets.push({ x: ship.x, y: ship.y, xv: Math.cos(ship.a)*7 + ship.xv, yv: Math.sin(ship.a)*7 + ship.yv, life: 60 });
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', e => { keys[e.code] = false; });

    function loop() {
      // Logic
      if(keys['ArrowLeft'] || keys['KeyA']) ship.a -= 0.08;
      if(keys['ArrowRight'] || keys['KeyD']) ship.a += 0.08;
      if(keys['ArrowUp'] || keys['KeyW']) {
        ship.xv += Math.cos(ship.a) * 0.15;
        ship.yv += Math.sin(ship.a) * 0.15;
        ship.thrust = true;
      } else {
        ship.thrust = false;
        ship.xv *= 0.985;
        ship.yv *= 0.985;
      }

      ship.x = (ship.x + ship.xv + W) % W;
      ship.y = (ship.y + ship.yv + H) % H;

      // Bullets
      for(let i=bullets.length-1; i>=0; i--) {
        const b = bullets[i];
        b.x = (b.x + b.xv + W) % W;
        b.y = (b.y + b.yv + H) % H;
        b.life--;
        if(b.life <= 0) bullets.splice(i, 1);
      }

      // Asteroids & Collisions
      for(let i=roids.length-1; i>=0; i--) {
        const ro = roids[i];
        ro.x = (ro.x + ro.xv + W) % W;
        ro.y = (ro.y + ro.yv + H) % H;

        // bullet collision
        for(let j=bullets.length-1; j>=0; j--) {
          const bu = bullets[j];
          const dist = Math.hypot(bu.x - ro.x, bu.y - ro.y);
          if(dist < ro.r) {
            bullets.splice(j, 1);
            score += Math.floor(100 / (ro.r / 10));
            document.getElementById('sc').innerText = score;
            if(ro.r > 16) {
              spawnRoid(ro.x, ro.y, ro.r / 1.8);
              spawnRoid(ro.x, ro.y, ro.r / 1.8);
            }
            roids.splice(i, 1);
            break;
          }
        }
      }
      if(roids.length < 4) spawnRoid();

      // Render
      ctx.fillStyle = '#080b11';
      ctx.fillRect(0, 0, W, H);

      // Starfield dots
      ctx.fillStyle = 'rgba(255,255,255,0.2)';
      for(let s=0; s<20; s++) {
        ctx.fillRect((s*137)%W, (s*241)%H, 1, 1);
      }

      // Ship
      ctx.save();
      ctx.translate(ship.x, ship.y);
      ctx.rotate(ship.a);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(-10, -8);
      ctx.lineTo(-6, 0);
      ctx.lineTo(-10, 8);
      ctx.closePath();
      ctx.stroke();

      if(ship.thrust) {
        ctx.strokeStyle = '#f97316';
        ctx.beginPath();
        ctx.moveTo(-7, -4);
        ctx.lineTo(-15, 0);
        ctx.lineTo(-7, 4);
        ctx.stroke();
      }
      ctx.restore();

      // Bullets
      ctx.fillStyle = '#e0f2fe';
      for(const b of bullets) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, 2, 0, Math.PI*2);
        ctx.fill();
      }

      // Asteroids
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.8;
      for(const ro of roids) {
        ctx.beginPath();
        ctx.arc(ro.x, ro.y, ro.r, 0, Math.PI*2);
        ctx.stroke();
      }

      requestAnimationFrame(loop);
    }
    loop();
  </script>
</body>
</html>`,
    },
    metadata: {
      tags: ['game', 'arcade', 'canvas', 'retro', 'html5', 'space'],
      version: '1.2.0',
      isFavorite: true,
      notes: 'Playable inside the Web Game Player Layer.',
    },
    relations: [
      {
        targetId: 'med-pixel-005',
        targetTitle: 'Cyberpunk Sprite Matrix',
        relationType: 'collection_item',
      },
    ],
    createdAt: '2026-11-01T12:00:00Z',
    updatedAt: '2026-11-01T12:00:00Z',
  },

  // 8. Web Game: 2048 Puzzle (HTML5 / JS)
  {
    id: 'game-2048-008',
    title: '2048 Sliding Number Puzzle (HTML5 & DOM Engine)',
    category: 'software',
    subCategory: 'web_game',
    summary:
      'Offline HTML5 implementation of the beloved 2048 tile sliding game. Join matching numbers, slide across the 4x4 grid, and reach the 2048 tile.',
    source: {
      sourceType: 'url',
      originalUrl: 'https://github.com/gabrielecirulli/2048',
      author: 'Gabriele Cirulli',
      license: 'MIT License',
      importedAt: '2026-11-02T15:30:00Z',
    },
    content: {
      entrypoint: 'index.html',
      sizeBytes: 124000,
      sha256: 'f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6',
      gameTechnology: 'html5',
      htmlEmbedContent: `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { margin:0; background:#0f172a; color:#f8fafc; font-family:sans-serif; display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; user-select:none; }
    h1 { margin:0 0 8px; font-size:24px; color:#38bdf8; }
    #score-box { margin-bottom:12px; font-size:14px; color:#94a3b8; }
    #grid { display:grid; grid-template-columns:repeat(4, 60px); grid-gap:8px; background:#1e293b; padding:8px; border-radius:8px; border:1px solid #334155; }
    .cell { width:60px; height:60px; background:#334155; border-radius:4px; display:flex; align-items:center; justify-content:center; font-size:18px; font-weight:bold; color:#f1f5f9; }
    .val-2 { background:#475569; color:#f8fafc; }
    .val-4 { background:#64748b; color:#f8fafc; }
    .val-8 { background:#ea580c; color:#fff; }
    .val-16 { background:#f97316; color:#fff; }
    .val-32 { background:#e11d48; color:#fff; }
    .val-64 { background:#be123c; color:#fff; }
    .val-128 { background:#ca8a04; color:#fff; font-size:16px; }
    .val-256 { background:#eab308; color:#fff; font-size:16px; }
    .val-512 { background:#16a34a; color:#fff; font-size:16px; }
    .val-1024 { background:#2563eb; color:#fff; font-size:14px; }
    .val-2048 { background:#9333ea; color:#fff; font-size:14px; }
  </style>
</head>
<body>
  <h1>2048 OFFLINE</h1>
  <div id="score-box">SCORE: <span id="score">0</span> | Use ARROW KEYS</div>
  <div id="grid"></div>
  <script>
    let board = Array(16).fill(0);
    let score = 0;
    const grid = document.getElementById('grid');
    function addRandom() {
      const empties = board.map((v, i) => v === 0 ? i : null).filter(v => v !== null);
      if(empties.length > 0) {
        const spot = empties[Math.floor(Math.random() * empties.length)];
        board[spot] = Math.random() < 0.9 ? 2 : 4;
      }
    }
    function render() {
      grid.innerHTML = '';
      board.forEach(v => {
        const d = document.createElement('div');
        d.className = 'cell ' + (v ? 'val-' + v : '');
        d.textContent = v ? v : '';
        grid.appendChild(d);
      });
      document.getElementById('score').innerText = score;
    }
    function slide(row) {
      let arr = row.filter(x => x !== 0);
      for(let i=0; i<arr.length-1; i++) {
        if(arr[i] === arr[i+1]) {
          arr[i] *= 2;
          score += arr[i];
          arr.splice(i+1, 1);
        }
      }
      while(arr.length < 4) arr.push(0);
      return arr;
    }
    function move(dir) {
      let changed = false;
      let newBoard = [...board];
      if(dir === 'left' || dir === 'right') {
        for(let r=0; r<4; r++) {
          let row = [board[r*4], board[r*4+1], board[r*4+2], board[r*4+3]];
          if(dir === 'right') row.reverse();
          let s = slide(row);
          if(dir === 'right') s.reverse();
          for(let c=0; c<4; c++) newBoard[r*4+c] = s[c];
        }
      } else {
        for(let c=0; c<4; c++) {
          let col = [board[c], board[c+4], board[c+8], board[c+12]];
          if(dir === 'down') col.reverse();
          let s = slide(col);
          if(dir === 'down') s.reverse();
          for(let r=0; r<4; r++) newBoard[r*4+c] = s[r];
        }
      }
      if(newBoard.some((v, i) => v !== board[i])) {
        board = newBoard;
        addRandom();
        render();
      }
    }
    window.addEventListener('keydown', e => {
      if(e.key === 'ArrowLeft') { move('left'); e.preventDefault(); }
      if(e.key === 'ArrowRight') { move('right'); e.preventDefault(); }
      if(e.key === 'ArrowUp') { move('up'); e.preventDefault(); }
      if(e.key === 'ArrowDown') { move('down'); e.preventDefault(); }
    });
    addRandom(); addRandom(); render();
  </script>
</body>
</html>`,
    },
    metadata: {
      tags: ['game', 'puzzle', 'html5', 'numbers', 'classic'],
      version: '2.1.0',
      isFavorite: false,
    },
    relations: [],
    createdAt: '2026-11-02T15:30:00Z',
    updatedAt: '2026-11-02T15:30:00Z',
  },

  // 9. Document: W3C Decentralized Identifiers
  {
    id: 'doc-w3c-did-009',
    title: 'W3C Decentralized Identifiers (DIDs) v1.0 Core Architecture',
    category: 'documents',
    subCategory: 'pdf',
    summary:
      'Official W3C Recommendation standard for verifiable, decentralized digital identities independent of any centralized registry, identity provider, or certificate authority.',
    source: {
      sourceType: 'url',
      originalUrl: 'https://www.w3.org/TR/did-core/',
      domain: 'w3.org',
      author: 'W3C Decentralized Identifier Working Group',
      license: 'W3C Software and Document Notice and License',
      importedAt: '2026-10-05T08:00:00Z',
    },
    content: {
      entrypoint: 'did-core-spec.pdf',
      sizeBytes: 2450000,
      sha256: 'a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7',
      rawText:
        'Decentralized identifiers (DIDs) are a new type of identifier that enables verifiable, decentralized digital identity. A DID refers to any subject determined by the controller of the DID.',
    },
    metadata: {
      tags: ['specification', 'w3c', 'identity', 'cryptography', 'standards'],
      isFavorite: false,
    },
    relations: [
      {
        targetId: 'art-local-first-001',
        targetTitle: 'Local-First Software',
        relationType: 'shared_source',
        label: 'Decentralized Trust',
      },
    ],
    createdAt: '2026-10-05T08:00:00Z',
    updatedAt: '2026-10-05T08:00:00Z',
  },

  // 10. Software: SQLite Relational Database Engine
  {
    id: 'soft-sqlite-010',
    title: 'SQLite C-Language Engine & FTS5 Full-Text Search Amalgamation',
    category: 'software',
    subCategory: 'code_repo',
    summary:
      'The most widely deployed SQL database engine in the world. Self-contained, serverless, zero-configuration, transactional SQL engine providing FTS5 full-text indexing.',
    source: {
      sourceType: 'url',
      originalUrl: 'https://sqlite.org',
      domain: 'sqlite.org',
      author: 'D. Richard Hipp',
      license: 'Public Domain',
      importedAt: '2026-10-01T10:00:00Z',
    },
    content: {
      entrypoint: 'sqlite3.c',
      sizeBytes: 8900000,
      sha256: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b',
      rawText:
        'SQLite is a C-language library that implements a small, fast, self-contained, high-reliability, full-featured, SQL database engine. The SQLite file format is stable, cross-platform, and backwards compatible.',
    },
    metadata: {
      tags: ['sqlite', 'database', 'c-language', 'fts5', 'embedded'],
      version: '3.46.1',
      upstreamUrl: 'https://sqlite.org/download.html',
      isFavorite: true,
      notes: 'Forms the catalog backend for Offline Web.',
    },
    relations: [
      {
        targetId: 'wiki-mediawiki-003',
        targetTitle: 'MediaWiki Architecture',
        relationType: 'shared_source',
        label: 'Relational Backend',
      },
    ],
    createdAt: '2026-10-01T10:00:00Z',
    updatedAt: '2026-11-03T18:00:00Z',
  },
];
