// Before / After Split Slider Compare Modal with Zoom

export class CompareViewer {
  constructor() {
    this.modal = document.getElementById('compareModal');
    this.viewport = document.getElementById('compareViewport');
    this.imgBefore = document.getElementById('compareImgBefore');
    this.imgAfter = document.getElementById('compareImgAfter');
    this.afterWrap = document.getElementById('compareAfterWrap');
    this.slider = document.getElementById('compareSlider');
    this.labelBefore = document.getElementById('compareLabelBefore');
    this.labelAfter = document.getElementById('compareLabelAfter');
    this.titleEl = document.getElementById('compareTitle');

    this.percent = 50;
    this.zoom = 1;
    this.dragging = false;

    this._bind();
  }

  _bind() {
    document.getElementById('btnCloseCompare').addEventListener('click', () => this.close());
    this.modal.querySelector('.modal-backdrop').addEventListener('click', () => this.close());

    document.getElementById('btnCompareZoomReset').addEventListener('click', () => this._setZoom(1));
    document.getElementById('btnCompareZoom200').addEventListener('click', () => this._setZoom(2));

    this.viewport.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this._updateFromPointer(e);
      this.viewport.setPointerCapture(e.pointerId);
    });

    this.viewport.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this._updateFromPointer(e);
    });

    this.viewport.addEventListener('pointerup', () => {
      this.dragging = false;
    });

    this.viewport.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        this._setZoom(Math.min(4, Math.max(1, this.zoom * factor)));
      },
      { passive: false }
    );
  }

  _updateFromPointer(e) {
    const rect = this.viewport.getBoundingClientRect();
    const pct = Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100));
    this.percent = pct;
    this.afterWrap.style.clipPath = `inset(0 0 0 ${pct}%)`;
    this.slider.style.left = `${pct}%`;
  }

  _setZoom(z) {
    this.zoom = z;
    this.imgBefore.style.transform = `scale(${z})`;
    this.imgAfter.style.transform = `scale(${z})`;
  }

  open({ beforeUrl, afterUrl, beforeLabel = '原图', afterLabel = '4K 精修图', title = '🔍 4K 细节前后对比' }) {
    this.titleEl.textContent = title;
    this.imgBefore.src = beforeUrl;
    this.imgAfter.src = afterUrl;
    this.labelBefore.textContent = beforeLabel;
    this.labelAfter.textContent = afterLabel;
    this.percent = 50;
    this.afterWrap.style.clipPath = 'inset(0 0 0 50%)';
    this.slider.style.left = '50%';
    this._setZoom(1);
    this.modal.classList.remove('hidden');
  }

  close() {
    this.modal.classList.add('hidden');
  }
}
