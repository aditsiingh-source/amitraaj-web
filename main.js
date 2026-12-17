document.documentElement.classList.add('js');

/* ── Archive Access & Email-to-Unlock Flow ── */
// Optional: paste your Google Apps Script Web App URL or Formspree URL here to log unlocked emails
const EMAIL_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbyFoDOmSdjarPsWltf0dHpHn3wXVnMXa3xOxnuzZ4-rgahbZMcLmQbaFIPu7ikSr1ZSQw/exec';

const accessBtn = document.getElementById('archive-access-btn');
const modal = document.getElementById('welcome-modal');
const closeBtn = document.getElementById('modal-close-btn');
const modalSub = document.getElementById('modal-sub');
const emailForm = document.getElementById('email-gate-form');
const emailInput = document.getElementById('gate-email-input');
const gateSubmitBtn = document.getElementById('gate-submit-btn');
const gateError = document.getElementById('gate-error');
const driveWrap = document.getElementById('drive-unlock-wrap');

let isUnlocked = false;

if (accessBtn && modal) {
  accessBtn.addEventListener('click', () => {
    modal.classList.add('is-active');
    if (!isUnlocked && emailInput) {
      setTimeout(() => emailInput.focus(), 120);
    }
  });

  // Close modal on 'x' click
  closeBtn.addEventListener('click', () => {
    modal.classList.remove('is-active');
  });

  // Close modal when clicking the blurred background
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.classList.remove('is-active');
    }
  });
}

if (emailForm && emailInput && gateSubmitBtn && driveWrap) {
  emailInput.addEventListener('input', () => {
    if (gateError) gateError.hidden = true;
  });

  emailForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = emailInput.value.trim();
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

    if (!valid) {
      if (gateError) gateError.hidden = false;
      emailInput.focus();
      return;
    }

    if (gateError) gateError.hidden = true;
    emailInput.disabled = true;
    gateSubmitBtn.disabled = true;
    gateSubmitBtn.classList.add('is-loading');

    if (EMAIL_WEBHOOK_URL) {
      try {
        fetch(EMAIL_WEBHOOK_URL, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            email,
            source: window.location.hostname || 'amitraaj.in',
            timestamp: new Date().toISOString()
          }),
          keepalive: true
        }).catch(() => {});
      } catch (_) {}
    }

    // 1 second loading, then reveal Drive Link
    setTimeout(() => {
      isUnlocked = true;
      emailForm.hidden = true;
      if (modalSub) {
        modalSub.textContent = 'Direct Link to our Trading Archive containing all sources.';
      }
      driveWrap.hidden = false;
      gateSubmitBtn.classList.remove('is-loading');
    }, 1000);
  });
}
/* ── Scroll reveal (staggered) ── */
(() => {
  const els = document.querySelectorAll('.reveal, .reveal-scale');
  if (!('IntersectionObserver' in window)) {
    els.forEach((el) => el.classList.add('is-in'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    let i = 0;
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      entry.target.style.transitionDelay = `${i++ * 80}ms`;
      entry.target.classList.add('is-in');
      io.unobserve(entry.target);
    });
  }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
  els.forEach((el) => io.observe(el));

  document.addEventListener('transitionend', (e) => {
    if (e.target.classList?.contains('is-in')) e.target.style.transitionDelay = '';
  });
})();

/* ── Hero title: split into letters, stagger in, dock-style lift + pop on hover ── */
(() => {
  const title = document.getElementById('hero-title');
  if (!title) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  title.setAttribute('aria-label', title.textContent.replace(/\s+/g, ' ').trim());

  const letters = [];
  const split = (node) => {
    [...node.childNodes].forEach((child) => {
      if (child.nodeType === Node.ELEMENT_NODE) { split(child); return; }
      if (child.nodeType !== Node.TEXT_NODE) return;
      const frag = document.createDocumentFragment();
      child.textContent.split(/(\s+)/).forEach((part) => {
        if (!part) return;
        if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(' ')); return; }
        const word = document.createElement('span');
        word.className = 'word';
        word.setAttribute('aria-hidden', 'true');
        [...part].forEach((c) => {
          const ch = document.createElement('span');
          ch.className = 'ch';
          ch.textContent = c;
          word.appendChild(ch);
          letters.push(ch);
        });
        frag.appendChild(word);
      });
      child.replaceWith(frag);
    });
  };
  split(title);

  if (!reduced) {
    letters.forEach((ch) => ch.classList.add('is-hidden'));
    requestAnimationFrame(() => requestAnimationFrame(() => {
      letters.forEach((ch, i) => {
        ch.classList.add('is-entering');
        ch.style.transitionDelay = `${i * 22}ms`;
        ch.classList.remove('is-hidden');
      });
      setTimeout(() => letters.forEach((ch) => {
        ch.classList.remove('is-entering');
        ch.style.transitionDelay = '';
      }), letters.length * 22 + 1000);
    }));
  }

  if (reduced || !matchMedia('(hover: hover)').matches) return;

  title.addEventListener('pointermove', (e) => {
    letters.forEach((ch) => {
      const r = ch.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2);
      const dy = e.clientY - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy * 1.6);
      const f = Math.max(0, 1 - d / 140);
      ch.style.setProperty('--lift', `${(-f * f * 10).toFixed(2)}px`);
      ch.style.setProperty('--grow', (1 + f * f * 0.12).toFixed(3));
    });
  });
  title.addEventListener('pointerleave', () => {
    letters.forEach((ch) => { ch.style.removeProperty('--lift'); ch.style.removeProperty('--grow'); });
  });

  letters.forEach((ch) => {
    ch.addEventListener('pointerenter', () => {
      ch.classList.remove('is-pop');
      void ch.offsetWidth;
      ch.classList.add('is-pop');
    });
    ch.addEventListener('animationend', () => ch.classList.remove('is-pop'));
  });
})();

/* ── Tilt cards toward the cursor ── */
document.querySelectorAll('.tilt').forEach((card) => {
  if (!matchMedia('(hover: hover)').matches) return;
  card.addEventListener('pointermove', (e) => {
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    const max = Number(card.dataset.tilt || 8);
    card.style.setProperty('--ry', `${x * max}deg`);
    card.style.setProperty('--rx', `${-y * max}deg`);
  });
  card.addEventListener('pointerleave', () => {
    card.style.removeProperty('--rx');
    card.style.removeProperty('--ry');
  });
});