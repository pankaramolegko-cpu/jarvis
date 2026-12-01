interface MiniApi {
  ui: {
    expand(): Promise<boolean>;
    miniToggle(): void;
    miniContext(): void;
    miniMoveBy(dx: number, dy: number): void;
  };
  events: {
    onState(cb: (d: { state: string; level: number }) => void): void;
    onCaption(cb: (c: { role: string; text: string }) => void): void;
    onMiniConfig(cb: (c: { anchor: string; orb: number }) => void): void;
  };
}

const api = (window as unknown as { jarvis: MiniApi }).jarvis;
const wrap = document.getElementById('wrap') as HTMLElement;
const orb = document.getElementById('orb') as HTMLElement;
const label = document.getElementById('label') as HTMLElement;
const caption = document.getElementById('caption') as HTMLElement;
const who = document.getElementById('who') as HTMLElement;
const ctext = document.getElementById('ctext') as HTMLElement;

const LABELS: Record<string, string> = {
  idle: 'JARVIS',
  listening: 'LISTENING',
  checking: 'VERIFYING',
  thinking: 'THINKING',
  speaking: 'SPEAKING',
  denied: 'DENIED',
};

function render(state: string, level: number): void {
  const safe = LABELS[state] ? state : 'idle';
  orb.className = `orb ${safe === 'idle' ? '' : safe}`.trim();
  orb.style.setProperty('--level', Math.max(0, Math.min(1, Number(level) || 0)).toFixed(3));
  label.textContent = LABELS[safe];
}

api.events.onState((d) => render(d.state, d.level));

/* ------------------------------------------------------------------ */
/* captions                                                            */
/* ------------------------------------------------------------------ */

const ROLE_LABEL: Record<string, string> = {
  user: 'YOU',
  assistant: 'JARVIS',
  system: 'JARVIS',
};

let captionTimer: ReturnType<typeof setTimeout> | null = null;

api.events.onCaption((c) => {
  const text = (c.text || '').trim();
  if (captionTimer) {
    clearTimeout(captionTimer);
    captionTimer = null;
  }
  if (!text) {
    caption.classList.remove('show');
    captionTimer = setTimeout(() => {
      ctext.textContent = '';
      captionTimer = null;
    }, 200);
    return;
  }
  const role = ROLE_LABEL[c.role] ? c.role : 'assistant';
  caption.className = `caption ${role} show`;
  who.textContent = ROLE_LABEL[role];
  ctext.textContent = text;
});

/* ------------------------------------------------------------------ */
/* layout                                                              */
/* ------------------------------------------------------------------ */

api.events.onMiniConfig((c) => {
  if (typeof c.orb === 'number' && c.orb > 0) wrap.style.setProperty('--orb', `${c.orb}px`);
  wrap.classList.toggle('right', typeof c.anchor === 'string' && c.anchor.endsWith('right'));
});

/* ------------------------------------------------------------------ */
/* drag + click + double click                                         */
/* ------------------------------------------------------------------ */

let pressing = false;
let moved = 0;
let lastX = 0;
let lastY = 0;
let clickTimer: ReturnType<typeof setTimeout> | null = null;

wrap.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  pressing = true;
  moved = 0;
  lastX = e.screenX;
  lastY = e.screenY;
  wrap.setPointerCapture(e.pointerId);
});

wrap.addEventListener('pointermove', (e) => {
  if (!pressing) return;
  const dx = e.screenX - lastX;
  const dy = e.screenY - lastY;
  if (!dx && !dy) return;
  moved += Math.abs(dx) + Math.abs(dy);
  lastX = e.screenX;
  lastY = e.screenY;
  api.ui.miniMoveBy(dx, dy);
});

function endPress(e: PointerEvent): void {
  if (!pressing) return;
  pressing = false;
  try {
    wrap.releasePointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  if (moved > 6) return;
  if (clickTimer) {
    clearTimeout(clickTimer);
    clickTimer = null;
  }
  clickTimer = setTimeout(() => {
    clickTimer = null;
    api.ui.miniToggle();
  }, 240);
}

wrap.addEventListener('pointerup', endPress);
wrap.addEventListener('pointercancel', (e) => {
  pressing = false;
  try {
    wrap.releasePointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
});

wrap.addEventListener('dblclick', (e) => {
  e.preventDefault();
  if (clickTimer) {
    clearTimeout(clickTimer);
    clickTimer = null;
  }
  void api.ui.expand();
});

wrap.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  api.ui.miniContext();
});

// The caption is just text: clicking it should not start a conversation.
caption.addEventListener('pointerdown', (e) => e.stopPropagation());
caption.addEventListener('pointerup', (e) => e.stopPropagation());
caption.addEventListener('dblclick', (e) => e.stopPropagation());

// Don't let the OS drag the transparent window like an image.
window.addEventListener('dragstart', (e) => e.preventDefault());
