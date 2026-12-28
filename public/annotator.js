// Red-Box & Arrow Annotator for Precision Local Refinements (Cowart-inspired)

export class RedBoxAnnotator {
  constructor({ onSave }) {
    this.onSave = onSave;
    this.modal = document.getElementById('annotatorModal');
    this.canvas = document.getElementById('annotatorCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.itemsEl = document.getElementById('annotationItems');
    this.globalNoteEl = document.getElementById('annGlobalNote');
    this.engineSelect = document.getElementById('annEngineSelect');
    this.resSelect = document.getElementById('annResSelect');
    this.bananaParamsEl = document.getElementById('annBananaParams');
    this.engineHintEl = document.getElementById('annEngineHint');
    this.submitBtn = document.getElementById('btnSaveAndQueueBanana');

    this.node = null;
    this.img = null;
    this.tool = 'rect';
    this.shapes = [];
    this.drawing = false;
    this.startPt = null;
    this.currentPt = null;

    this._bind();
  }

  _bind() {
    document.getElementById('btnCloseAnnotator').addEventListener('click', () => this.close());
    this.modal.querySelector('.modal-backdrop').addEventListener('click', () => this.close());

    document.querySelectorAll('.ann-tool').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.ann-tool').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.tool = btn.dataset.tool;
      });
    });

    document.getElementById('btnAnnUndo').addEventListener('click', () => {
      this.shapes.pop();
      this._render();
      this._renderSidebar();
    });

    document.getElementById('btnAnnClear').addEventListener('click', () => {
      this.shapes = [];
      this._render();
      this._renderSidebar();
    });

    document.getElementById('btnSaveAnnotationOnly').addEventListener('click', () => this._commit(false));
    document.getElementById('btnSaveAndQueueBanana').addEventListener('click', () => this._commit(true));

    if (this.engineSelect) {
      this.engineSelect.addEventListener('change', () => {
        try {
          localStorage.setItem('rc_ann_engine', this.engineSelect.value);
        } catch {}
        this._syncEngineUI();
      });
    }
    if (this.resSelect) {
      this.resSelect.addEventListener('change', () => {
        try {
          localStorage.setItem('rc_ann_res', this.resSelect.value);
        } catch {}
        this._syncEngineUI();
      });
    }

    this.canvas.addEventListener('pointerdown', (e) => {
      const pt = this._toCanvasCoords(e);
      this.drawing = true;
      this.startPt = pt;
      this.currentPt = pt;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.drawing) return;
      this.currentPt = this._toCanvasCoords(e);
      this._render();
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.drawing) return;
      this.drawing = false;
      this.currentPt = this._toCanvasCoords(e);
      const dx = Math.abs(this.currentPt.x - this.startPt.x);
      const dy = Math.abs(this.currentPt.y - this.startPt.y);
      if (dx > 12 || dy > 12) {
        this.shapes.push({
          type: this.tool,
          x1: Math.round(this.startPt.x),
          y1: Math.round(this.startPt.y),
          x2: Math.round(this.currentPt.x),
          y2: Math.round(this.currentPt.y),
          text: '',
        });
        this._renderSidebar();
      }
      this.startPt = null;
      this.currentPt = null;
      this._render();
    });
  }

  _toCanvasCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = this.canvas.width / rect.width;
    const scaleY = this.canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  _syncEngineUI() {
    const engine = this.engineSelect?.value || 'doubao55';
    const res = this.resSelect?.value || '2K';
    const isDoubao = engine === 'doubao55';
    if (this.bananaParamsEl) this.bananaParamsEl.classList.toggle('hidden', isDoubao);
    if (this.submitBtn) {
      this.submitBtn.textContent = isDoubao ? '保存并用豆包局部精修' : `保存并用 Banana 精修（${res}）`;
    }
    if (this.engineHintEl) {
      this.engineHintEl.textContent = isDoubao
        ? '自动把无标注原图 + 红框定位图发给豆包，改完自动同步回画布'
        : 'Antigravity 内置优先 → 冷却时自动切 AI Studio 免费网页端接力';
    }
  }

  open(node) {
    this.node = node;
    this.shapes = Array.isArray(node.annotations) ? JSON.parse(JSON.stringify(node.annotations)) : [];
    this.globalNoteEl.value = node.annotationNote || '';
    if (this.engineSelect) {
      const savedEngine = localStorage.getItem('rc_ann_engine');
      this.engineSelect.value = savedEngine === 'banana4k' || savedEngine === 'doubao55' ? savedEngine : 'doubao55';
    }
    if (this.resSelect) {
      const savedRes = localStorage.getItem('rc_ann_res');
      this.resSelect.value = savedRes === '4K' || savedRes === '2K' ? savedRes : '2K';
    }
    this._syncEngineUI();
    this.modal.classList.remove('hidden');

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.img = img;
      // Keep crisp resolution up to 1800px max side
      const maxSide = 1800;
      const ratio = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      this.canvas.width = Math.round(img.naturalWidth * ratio);
      this.canvas.height = Math.round(img.naturalHeight * ratio);
      this._render();
      this._renderSidebar();
    };
    img.src = node.imageUrl;
  }

  close() {
    this.modal.classList.add('hidden');
    this.node = null;
    this.img = null;
  }

  _drawShape(s, index) {
    const ctx = this.ctx;
    const strokeW = Math.max(3, Math.round(this.canvas.width / 260));
    ctx.save();
    ctx.strokeStyle = '#ff2d2d';
    ctx.fillStyle = 'rgba(255, 45, 45, 0.10)';
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (s.type === 'rect') {
      const rx = Math.min(s.x1, s.x2);
      const ry = Math.min(s.y1, s.y2);
      const rw = Math.abs(s.x2 - s.x1);
      const rh = Math.abs(s.y2 - s.y1);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx, ry, rw, rh);
      this._drawBadge(rx, ry, index + 1);
    } else if (s.type === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();

      const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
      const headLen = strokeW * 4.5;
      ctx.beginPath();
      ctx.moveTo(s.x2, s.y2);
      ctx.lineTo(s.x2 - headLen * Math.cos(angle - Math.PI / 6), s.y2 - headLen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(s.x2 - headLen * Math.cos(angle + Math.PI / 6), s.y2 - headLen * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fillStyle = '#ff2d2d';
      ctx.fill();
      this._drawBadge(s.x1, s.y1, index + 1);
    }
    ctx.restore();
  }

  _drawBadge(x, y, num) {
    const ctx = this.ctx;
    const r = Math.max(14, Math.round(this.canvas.width / 65));
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.round(r * 1.15)}px -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(num), x, y + 1);
    ctx.restore();
  }

  _render() {
    if (!this.img) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.drawImage(this.img, 0, 0, this.canvas.width, this.canvas.height);
    this.shapes.forEach((s, idx) => this._drawShape(s, idx));
    if (this.drawing && this.startPt && this.currentPt) {
      this._drawShape(
        {
          type: this.tool,
          x1: this.startPt.x,
          y1: this.startPt.y,
          x2: this.currentPt.x,
          y2: this.currentPt.y,
        },
        this.shapes.length
      );
    }
  }

  _renderSidebar() {
    this.itemsEl.innerHTML = '';
    if (this.shapes.length === 0) {
      this.itemsEl.innerHTML = '<div style="color:#666e85;font-size:12px;">在左侧图片上拖拽画红框或箭头，编号会自动出现在这里。</div>';
      return;
    }
    this.shapes.forEach((s, idx) => {
      const row = document.createElement('div');
      row.className = 'ann-item';
      row.innerHTML = `
        <span class="ann-num">${idx + 1}</span>
        <input type="text" placeholder="写明第 ${idx + 1} 处要改什么..." value="${(s.text || '').replace(/"/g, '&quot;')}" />
      `;
      row.querySelector('input').addEventListener('input', (e) => {
        s.text = e.target.value;
      });
      this.itemsEl.appendChild(row);
    });
  }

  async _commit(queueRender) {
    if (!this.node) return;
    let cleanDataUrl = '';
    if (this.img && !this.node.imagePath) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.ctx.drawImage(this.img, 0, 0, this.canvas.width, this.canvas.height);
      cleanDataUrl = this.canvas.toDataURL('image/png');
    }
    this._render();
    const dataUrl = this.canvas.toDataURL('image/png');
    const summaryParts = this.shapes
      .map((s, i) => `【红框/标注${i + 1}】${s.text || '优化细节与材质质感'}`)
      .filter(Boolean);
    const note = this.globalNoteEl.value.trim();
    if (note) summaryParts.push(note);

    const engine = this.engineSelect?.value || 'doubao55';
    const resolution = this.resSelect?.value || '2K';

    await this.onSave({
      node: this.node,
      cleanDataUrl,
      annotatedDataUrl: dataUrl,
      annotations: this.shapes,
      annotationNote: note,
      combinedPrompt: summaryParts.join('；'),
      queueBanana: queueRender,
      queueRender,
      engine,
      resolution,
    });
    this.close();
  }
}
