'use strict';

(() => {
  const byId = (id) => document.getElementById(id);
  const stage = byId('stage');
  const editor = byId('layoutEditor');
  const guide = byId('chatGuide');
  const slider = byId('chatHeight');
  const value = byId('chatHeightValue');
  const cancel = byId('layoutCancel');
  const save = byId('layoutSave');
  const status = byId('layoutStatus');
  let savedHeight = slider.valueAsNumber;
  let saving = false;

  function fitStage() {
    const { clientWidth, clientHeight } = document.documentElement;
    const scale = Math.min(clientWidth / stage.offsetWidth, clientHeight / stage.offsetHeight);
    stage.style.setProperty('--scale', scale);
  }

  function hasDraft() {
    return slider.valueAsNumber !== savedHeight;
  }

  function preview() {
    const height = `${slider.valueAsNumber} px`;
    stage.style.setProperty('--chat-height', `${slider.valueAsNumber}px`);
    value.value = height;
    slider.setAttribute('aria-valuetext', height);
    slider.disabled = saving;
    cancel.disabled = saving;
    cancel.textContent = hasDraft() ? 'Discard changes' : 'Close';
    save.disabled = saving || !hasDraft();
  }

  function setEditor(open) {
    if (saving) return;
    editor.hidden = !open;
    guide.hidden = !open;
    slider.value = savedHeight;
    status.textContent = '';
    preview();
    if (open) slider.focus();
  }

  window.applyArenaLayout = (settings) => {
    const height = settings?.chatHeight;
    if (!Number.isInteger(height) || height < Number(slider.min) || height > Number(slider.max)) return;
    const keepDraft = !editor.hidden && hasDraft();
    savedHeight = height;
    if (!keepDraft) slider.value = savedHeight;
    preview();
  };

  slider.addEventListener('input', () => {
    status.textContent = '';
    preview();
  });
  cancel.addEventListener('click', () => setEditor(false));
  editor.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || !hasDraft()) return;
    const chatHeight = slider.valueAsNumber;
    saving = true;
    status.textContent = 'Saving…';
    preview();
    try {
      const response = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { chatHeight } }),
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error();
      const { config } = await response.json();
      if (config?.settings?.chatHeight !== chatHeight) throw new Error();
      window.applyArenaLayout(config.settings);
      saving = false;
      setEditor(false);
    } catch {
      saving = false;
      status.textContent = 'Couldn’t confirm the save. Check the connection and try again.';
      preview();
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'KeyE' || event.key.toLowerCase() === 'e') {
      event.preventDefault();
      setEditor(editor.hidden);
    } else if (event.key === 'Escape' && !editor.hidden) {
      event.preventDefault();
      setEditor(false);
    }
  });

  fitStage();
  window.addEventListener('resize', fitStage);
  window.visualViewport?.addEventListener('resize', fitStage);
  setEditor(new URLSearchParams(window.location.search).get('edit') === '1');
})();
