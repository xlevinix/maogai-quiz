(() => {
  'use strict';

  const STORAGE_KEY = 'maogai_quiz_state_v1';
  const THEME_KEY = 'maogai-color-scheme';
  const IDB_NAME = 'maogai_quiz_backup_db';
  const IDB_STORE = 'kv';
  const IDB_KEY = 'state_v1';

  const SOURCE_SHORT = {
    mock_word: '期末模拟卷',
    choice2023: '2023版选择题',
    bank500: '题库500题',
    maogai_2023_qa: '2023题库及答案',
    maogai_choice: '选择题汇编',
  };

  const SECTION_DESCS = {
    mock: '今日两套期末模拟卷（卷一 50 + 卷二 50），逐题附教材原文解析与纠错',
    chapter_core: '2023版分章精炼选择题（第 1–7 章），体量小、重复率高，适合快速过全书骨架',
    high_freq: '跨多套题库高频母题 + 模拟卷同考点变式延伸，考前冲高分核心区',
    supplement: '2023版毛概范围内的其余题目，学有余力时用来全面扫盲',
    legacy_ext: '旧版教材第 8–14 章习思想/新时代专题题，单独隔离不干扰核心复习',
    all: '全部 1,404 道毛概题库（含模拟卷精解、章节精选、高频重点、查漏补缺与旧版扩展）',
  };

  const TYPE_LABELS = {
    single: '单选题',
    multiple: '多选题',
    judge: '判断题',
    fill: '填空题',
  };

  // 运行时状态
  let allQuestions = [];
  let filteredList = [];
  let currentIdx = 0;
  let multiDraft = new Set();
  let peekCurrent = false;
  let autoNextTimer = null;
  let wrongSessionAnswers = {};

  const ui = {
    view: 'practice', // practice | wrong | favorites
    section: 'mock',  // mock | chapter_core | high_freq | supplement | legacy_ext | all
    source: 'all',
    chapter: 'all',
    type: 'all',
    search: '',
    random: false,
    studyMode: false,
    unansweredOnly: false,
  };

  let state = loadState();

  function defaultState() {
    return {
      answers: {},    // id -> { selected: string[], isCorrect: boolean, ts: number }
      wrongBook: {},  // id -> { count: number, streak: number, lastWrongAt: number }
      favorites: [],  // id[]
      settings: {
        autoNext: true,
        wrongRemoveStreak: 1, // 0=不自动移出, 1=答对1次移出, 2=连对2次移出
        hideStats: false,
      },
      lastQuestionId: {
        practice: null,
        wrong: null,
        favorites: null,
      },
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        settings: { ...defaultState().settings, ...(parsed.settings || {}) },
        lastQuestionId: { ...defaultState().lastQuestionId, ...(parsed.lastQuestionId || {}) },
      };
    } catch {
      return defaultState();
    }
  }

  // IndexedDB 双备份工具（防止 localStorage 意外丢失）
  function openBackupDB() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('no idb'));
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function saveToIDB(snapshot) {
    openBackupDB()
      .then((db) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(snapshot, IDB_KEY);
      })
      .catch(() => {});
  }

  function loadFromIDB() {
    return openBackupDB()
      .then(
        (db) =>
          new Promise((resolve) => {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
          })
      )
      .catch(() => null);
  }

  function requestPersistentStorage() {
    const descEl = document.getElementById('storage-status-desc');
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage
        .persist()
        .then((granted) => {
          if (descEl && granted) {
            descEl.textContent = '已获得浏览器持久化存储保护 + 本地双备份（localStorage & IndexedDB），也可复制同步码存到备忘录。';
          }
        })
        .catch(() => {});
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
    saveToIDB(state);
  }

  // DOM 引用
  const $ = (id) => document.getElementById(id);
  const elSubtitle = $('header-subtitle');
  const elBadgeWrong = $('badge-wrong');
  const elBadgeFav = $('badge-fav');
  const elSectionWrap = $('section-nav-wrap');
  const elSectionBar = $('section-bar');
  const elSectionDesc = $('section-desc');
  const elFilterSource = $('filter-source');
  const elFilterChapter = $('filter-chapter');
  const elFilterType = $('filter-type');
  const elFilterSearch = $('filter-search');
  const elBtnOrder = $('btn-order');
  const elBtnStudyMode = $('btn-study-mode');
  const elBtnUnanswered = $('btn-unanswered-only');

  const elStatPos = $('stat-pos');
  const elStatMetrics = $('stat-metrics');
  const elBtnToggleStats = $('btn-toggle-stats');
  const elStatCorrect = $('stat-correct');
  const elStatWrong = $('stat-wrong');
  const elStatRate = $('stat-rate');
  const elProgressFill = $('progress-fill');

  const elWrongBanner = $('wrong-banner');
  const elWrongBannerDesc = $('wrong-banner-desc');
  const elBtnRemoveWrong = $('btn-remove-current-wrong');
  const elBtnClearWrong = $('btn-clear-wrong');
  const elPrintRoot = $('print-root');

  const elCard = $('question-card');
  const elEmpty = $('empty-state');
  const elEmptyTitle = $('empty-title');
  const elEmptyDesc = $('empty-desc');

  const elTypeTag = $('q-type-tag');
  const elSourceTag = $('q-source-tag');
  const elChapterTag = $('q-chapter-tag');
  const elReasonTag = $('q-reason-tag');
  const elWrongCount = $('q-wrong-count');
  const elOrigNum = $('q-orig-num');
  const elStem = $('q-stem');
  const elOptions = $('options-list');
  const elFillArea = $('fill-area');
  const elFillInput = $('fill-input');
  const elBtnFillCheck = $('btn-fill-check');
  const elBtnFillReveal = $('btn-fill-reveal');
  const elBtnFillOk = $('btn-fill-mark-ok');
  const elBtnFillErr = $('btn-fill-mark-err');
  const elMultiWrap = $('multi-submit-wrap');
  const elBtnMultiSubmit = $('btn-multi-submit');
  const elFeedback = $('feedback-box');
  const elFeedbackStatus = $('feedback-status');
  const elFeedbackAnswer = $('feedback-answer');
  const elFeedbackExtra = $('feedback-extra');
  const elFeedbackExplanation = $('feedback-explanation');

  const elBtnPrev = $('btn-prev');
  const elBtnNext = $('btn-next');
  const elBtnFav = $('btn-fav');
  const elFavIcon = $('fav-icon');
  const elBtnPeek = $('btn-peek');

  const dlgSheet = $('dialog-sheet');
  const elSheetGrid = $('sheet-grid');
  const dlgSettings = $('dialog-settings');
  const elToast = $('toast');

  // Toast 提示
  let toastTimer = null;
  function showToast(msg) {
    elToast.textContent = msg;
    elToast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      elToast.hidden = true;
    }, 2200);
  }

  // Dialog closedby="any" Safari 降级（遵循 modern-web-guidance light-dismiss 规范）
  function setupDialogLightDismissFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
      });
    }
  }

  // 主题切换（遵循 modern-web-guidance dark-mode-toggle 规范）
  function getStoredTheme() {
    try {
      const v = localStorage.getItem(THEME_KEY);
      return v === 'light' || v === 'dark' ? v : 'system';
    } catch {
      return 'system';
    }
  }

  function applyTheme(theme) {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (theme === 'light' || theme === 'dark') {
      meta.content = theme;
      try { localStorage.setItem(THEME_KEY, theme); } catch {}
    } else {
      meta.content = 'light dark';
      try { localStorage.removeItem(THEME_KEY); } catch {}
    }
    updateThemeButtons(theme);
  }

  function updateThemeButtons(theme) {
    const cur = theme || getStoredTheme();
    document.querySelectorAll('#setting-theme .seg-btn').forEach((btn) => {
      const active = btn.dataset.theme === cur;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });
  }

  window.addEventListener('storage', (e) => {
    if (e.key === THEME_KEY) {
      const theme = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'system';
      document.querySelector('meta[name="color-scheme"]').content =
        theme === 'system' ? 'light dark' : theme;
      updateThemeButtons(theme);
    }
  });

  // 章节下拉框联动更新
  function rebuildChapterOptions() {
    const prev = ui.chapter;
    const pool = allQuestions.filter((q) => {
      if (ui.view === 'practice' && ui.section !== 'all' && q.section !== ui.section) return false;
      if (ui.source !== 'all' && q.source !== ui.source) return false;
      return true;
    });
    const seen = new Map();
    for (const q of pool) {
      const key = `${q.source}::${q.chapter}`;
      if (!seen.has(key)) {
        seen.set(key, {
          value: q.chapter,
          label: ui.source === 'all' ? `${q.source === 'choice2023' ? '2023版' : '500题'} · ${q.chapter}` : q.chapter,
          count: 0,
        });
      }
      seen.get(key).count += 1;
    }

    elFilterChapter.innerHTML = '<option value="all">全部章节</option>';
    const uniqueChapters = new Map();
    for (const item of seen.values()) {
      if (!uniqueChapters.has(item.value)) {
        uniqueChapters.set(item.value, item.count);
      } else {
        uniqueChapters.set(item.value, uniqueChapters.get(item.value) + item.count);
      }
    }
    for (const [ch, cnt] of uniqueChapters.entries()) {
      const opt = document.createElement('option');
      opt.value = ch;
      opt.textContent = `${ch}（${cnt}）`;
      elFilterChapter.appendChild(opt);
    }
    if (uniqueChapters.has(prev)) {
      elFilterChapter.value = prev;
    } else {
      ui.chapter = 'all';
      elFilterChapter.value = 'all';
    }
  }

  function shuffleArray(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // 构建当前题单
  function rebuildList(preserveCurrentId = true) {
    clearTimeout(autoNextTimer);
    const currentIdBefore = preserveCurrentId && filteredList[currentIdx]
      ? filteredList[currentIdx].id
      : state.lastQuestionId[ui.view];

    const kw = ui.search.trim().toLowerCase();
    let list = allQuestions.filter((q) => {
      if (ui.view === 'wrong' && !state.wrongBook[q.id]) return false;
      if (ui.view === 'favorites' && !state.favorites.includes(q.id)) return false;
      if (ui.view === 'practice' && ui.section !== 'all' && q.section !== ui.section) return false;
      if (ui.source !== 'all' && q.source !== ui.source) return false;
      if (ui.chapter !== 'all' && q.chapter !== ui.chapter) return false;
      if (ui.type !== 'all' && q.type !== ui.type) return false;
      if (ui.unansweredOnly && state.answers[q.id]) return false;
      if (kw) {
        const hay = (q.question + ' ' + q.options.map((o) => o.text).join(' ') + ' ' + q.answer.join(' ') + ' ' + (q.explanation || '')).toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    if (ui.random) {
      list = shuffleArray(list);
    }

    filteredList = list;
    if (currentIdBefore) {
      const found = filteredList.findIndex((q) => q.id === currentIdBefore);
      currentIdx = found >= 0 ? found : 0;
    } else {
      currentIdx = 0;
    }

    multiDraft.clear();
    peekCurrent = false;
    updateBadges();
    render();
  }

  function updateBadges() {
    const wrongCnt = Object.keys(state.wrongBook).length;
    const favCnt = state.favorites.length;
    elBadgeWrong.textContent = String(wrongCnt);
    elBadgeFav.textContent = String(favCnt);
    elSubtitle.textContent = `共 ${allQuestions.length} 题 · 错题 ${wrongCnt}`;
  }

  function updateStats() {
    const total = filteredList.length;
    let ok = 0;
    let err = 0;
    for (const q of filteredList) {
      const rec = state.answers[q.id];
      if (!rec) continue;
      if (rec.isCorrect) ok++;
      else err++;
    }
    const done = ok + err;
    elStatPos.textContent = total ? `第 ${currentIdx + 1} / ${total} 题` : '0 / 0 题';
    elStatCorrect.textContent = String(ok);
    elStatWrong.textContent = String(err);
    elStatRate.textContent = done ? `${Math.round((ok / done) * 100)}%` : '--';
    elProgressFill.style.width = total ? `${((currentIdx + 1) / total) * 100}%` : '0%';
    applyStatsVisibility();
  }

  function applyStatsVisibility() {
    const hidden = Boolean(state.settings.hideStats);
    elStatMetrics.hidden = hidden;
    elBtnToggleStats.textContent = hidden ? '显示正确率' : '隐藏正确率';
    elBtnToggleStats.setAttribute('aria-pressed', String(hidden));
    const chk = $('setting-hide-stats');
    if (chk) chk.checked = hidden;
  }

  function formatAnswerDisplay(q) {
    if (q.type === 'fill') return q.answer.join(' / ');
    return q.answer.join('');
  }

  function render() {
    updateStats();

    // 专题板块条仅在刷题练习视图显示
    elSectionWrap.hidden = ui.view !== 'practice';
    if (!elSectionWrap.hidden) {
      elSectionDesc.textContent = SECTION_DESCS[ui.section] || '';
    }

    // 错题本上下文条
    const wrongTotal = Object.keys(state.wrongBook).length;
    elWrongBanner.hidden = ui.view !== 'wrong' || wrongTotal === 0;
    if (!elWrongBanner.hidden) {
      const streakRule = state.settings.wrongRemoveStreak;
      elWrongBannerDesc.textContent =
        streakRule === 0
          ? `当前共 ${wrongTotal} 道错题（需手动移出）`
          : `当前共 ${wrongTotal} 道错题 · 连续答对 ${streakRule} 次自动移出`;
    }

    if (filteredList.length === 0) {
      elCard.hidden = true;
      elEmpty.hidden = false;
      elBtnPrev.disabled = true;
      elBtnNext.disabled = true;
      elBtnFav.disabled = true;
      elBtnPeek.disabled = true;
      if (ui.view === 'wrong' && wrongTotal === 0) {
        elEmptyTitle.textContent = '错题本空空如也';
        elEmptyDesc.textContent = '太棒了！目前没有错题，去刷题练习挑战一下吧。';
      } else if (ui.view === 'favorites' && state.favorites.length === 0) {
        elEmptyTitle.textContent = '还没有收藏题目';
        elEmptyDesc.textContent = '刷题时点击底部“收藏”按钮，可以把重点题存到这里。';
      } else {
        elEmptyTitle.textContent = '没有找到匹配的题目';
        elEmptyDesc.textContent = '试试调整题库、章节、题型筛选或清空搜索词。';
      }
      return;
    }

    elCard.hidden = false;
    elEmpty.hidden = true;
    elBtnFav.disabled = false;
    elBtnPeek.disabled = false;

    const q = filteredList[currentIdx];
    state.lastQuestionId[ui.view] = q.id;
    saveState();

    // 顶部元信息
    elTypeTag.textContent = TYPE_LABELS[q.type] || q.type;
    elTypeTag.className = `q-tag q-tag-${q.type}`;
    elSourceTag.textContent = SOURCE_SHORT[q.source] || q.sourceName || q.source;
    elChapterTag.textContent = q.chapter;
    if (q.reason) {
      elReasonTag.hidden = false;
      elReasonTag.textContent = `🔥 ${q.reason}`;
    } else {
      elReasonTag.hidden = true;
    }
    elOrigNum.textContent = `#${q.origNum}`;

    const wrongInfo = state.wrongBook[q.id];
    if (wrongInfo) {
      elWrongCount.hidden = false;
      elWrongCount.textContent = `错 ${wrongInfo.count} 次`;
    } else {
      elWrongCount.hidden = true;
    }

    elStem.textContent = q.question;

    // 收藏按钮状态
    const isFav = state.favorites.includes(q.id);
    elBtnFav.setAttribute('aria-pressed', String(isFav));
    elFavIcon.textContent = isFav ? '★' : '☆';

    // 上下题按钮状态
    elBtnPrev.disabled = currentIdx <= 0;
    elBtnNext.disabled = currentIdx >= filteredList.length - 1;

    // 错题本中默认以未作答状态重刷，作答后立即展示本次反馈
    const rec = ui.view === 'wrong' ? wrongSessionAnswers[q.id] || null : state.answers[q.id];
    const showAnswer = ui.studyMode || peekCurrent || Boolean(rec);

    // 渲染不同题型
    elOptions.innerHTML = '';
    elOptions.classList.toggle('is-judge', q.type === 'judge');
    elFillArea.hidden = q.type !== 'fill';
    elMultiWrap.hidden = true;

    if (q.type === 'single' || q.type === 'multiple' || q.type === 'judge') {
      elOptions.hidden = false;
      const opts =
        q.type === 'judge'
          ? [
              { key: '对', text: '正确 ✓' },
              { key: '错', text: '错误 ✗' },
            ]
          : q.options;

      const selectedSet = new Set(rec ? rec.selected : Array.from(multiDraft));
      const answerSet = new Set(q.answer);

      for (const opt of opts) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'option-btn';
        btn.dataset.key = opt.key;

        if (showAnswer) {
          const isAns = answerSet.has(opt.key);
          const isSel = selectedSet.has(opt.key);
          if (isAns && isSel) btn.classList.add('is-correct');
          else if (!isAns && isSel) btn.classList.add('is-wrong');
          else if (isAns && !isSel) btn.classList.add(rec ? 'is-missed' : 'is-correct');
        } else if (selectedSet.has(opt.key)) {
          btn.classList.add('is-selected');
        }

        const keySpan = document.createElement('span');
        keySpan.className = 'option-key';
        keySpan.textContent = opt.key;

        const txtSpan = document.createElement('span');
        txtSpan.className = 'option-text';
        txtSpan.textContent = opt.text;

        btn.append(keySpan, txtSpan);
        btn.addEventListener('click', () => handleOptionClick(q, opt.key));
        elOptions.appendChild(btn);
      }

      if (q.type === 'multiple' && !showAnswer) {
        elMultiWrap.hidden = false;
        elBtnMultiSubmit.disabled = multiDraft.size === 0;
      }
    } else if (q.type === 'fill') {
      elOptions.hidden = true;
      elFillInput.value = rec && rec.selected && rec.selected[0] ? rec.selected[0] : '';
      elBtnFillOk.hidden = !peekCurrent || Boolean(rec);
      elBtnFillErr.hidden = !peekCurrent || Boolean(rec);
    }

    // 反馈框
    if (showAnswer) {
      elFeedback.hidden = false;
      elFeedback.className = 'feedback-box';
      elFeedbackExtra.hidden = true;
      const ansText = formatAnswerDisplay(q);

      if (rec) {
        elFeedback.classList.add(rec.isCorrect ? 'is-ok' : 'is-err');
        elFeedbackStatus.textContent = rec.isCorrect ? '回答正确 ✓' : '回答错误 ✗（已自动记入错题本）';
        elFeedbackAnswer.textContent = `正确答案：${ansText}`;
        if (!rec.isCorrect && rec.selected && rec.selected.length) {
          elFeedbackExtra.hidden = false;
          elFeedbackExtra.textContent = `你的选择：${rec.selected.join('')}`;
        }
      } else {
        elFeedbackStatus.textContent = ui.studyMode ? '背题模式' : '参考答案';
        elFeedbackAnswer.textContent = `正确答案：${ansText}`;
      }

      if (q.explanation) {
        elFeedbackExplanation.hidden = false;
        elFeedbackExplanation.textContent = `📖 解析：${q.explanation}`;
      } else {
        elFeedbackExplanation.hidden = true;
      }
    } else {
      elFeedback.hidden = true;
      elFeedbackExplanation.hidden = true;
    }
  }

  function recordResult(q, selectedArr, isCorrect) {
    const attempt = {
      selected: selectedArr,
      isCorrect,
      ts: Date.now(),
    };
    state.answers[q.id] = attempt;
    if (ui.view === 'wrong') {
      wrongSessionAnswers[q.id] = attempt;
    }

    if (!isCorrect) {
      const prev = state.wrongBook[q.id] || { count: 0, streak: 0, lastWrongAt: 0 };
      state.wrongBook[q.id] = {
        count: prev.count + 1,
        streak: 0,
        lastWrongAt: Date.now(),
      };
    } else if (state.wrongBook[q.id]) {
      const rule = state.settings.wrongRemoveStreak;
      const entry = state.wrongBook[q.id];
      entry.streak = (entry.streak || 0) + 1;
      if (rule > 0 && entry.streak >= rule) {
        delete state.wrongBook[q.id];
        showToast('已掌握，自动移出错题本 ✓');
      }
    }

    saveState();
    updateBadges();
  }

  function handleOptionClick(q, key) {
    if (ui.studyMode) return;
    if (ui.view === 'wrong' && wrongSessionAnswers[q.id]) return;
    if (ui.view !== 'wrong' && state.answers[q.id]) return;
    if (peekCurrent) return;

    if (q.type === 'single' || q.type === 'judge') {
      const isCorrect = q.answer.length === 1 && q.answer[0] === key;
      recordResult(q, [key], isCorrect);
      render();
      if (isCorrect && state.settings.autoNext && currentIdx < filteredList.length - 1) {
        clearTimeout(autoNextTimer);
        autoNextTimer = setTimeout(() => goRelative(1), 520);
      }
    } else if (q.type === 'multiple') {
      if (multiDraft.has(key)) multiDraft.delete(key);
      else multiDraft.add(key);
      render();
    }
  }

  function submitMultiple() {
    const q = filteredList[currentIdx];
    if (!q || q.type !== 'multiple' || multiDraft.size === 0) return;
    const selected = Array.from(multiDraft).sort();
    const expected = q.answer.slice().sort();
    const isCorrect = selected.length === expected.length && selected.every((v, i) => v === expected[i]);
    multiDraft.clear();
    recordResult(q, selected, isCorrect);
    render();
  }

  function normalizeFill(s) {
    return s
      .trim()
      .toLowerCase()
      .replace(/[《》“”"'‘’\s，,。\.、；;：:（）()]/g, '');
  }

  function checkFillAnswer() {
    const q = filteredList[currentIdx];
    if (!q || q.type !== 'fill') return;
    const val = elFillInput.value.trim();
    if (!val) {
      showToast('请先输入答案，或点击“直接看答案”');
      return;
    }
    const normInput = normalizeFill(val);
    const candidates = q.answer.flatMap((a) => a.split(/[\\/、|]/).map(normalizeFill)).filter(Boolean);
    const isCorrect = candidates.some((c) => c === normInput || (c.length >= 2 && normInput === c));
    recordResult(q, [val], isCorrect);
    render();
  }

  function goRelative(delta) {
    clearTimeout(autoNextTimer);
    const next = currentIdx + delta;
    if (next < 0 || next >= filteredList.length) return;
    currentIdx = next;
    multiDraft.clear();
    peekCurrent = false;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // 答题卡渲染
  function openSheet() {
    elSheetGrid.innerHTML = '';
    const frag = document.createDocumentFragment();
    filteredList.forEach((q, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sheet-cell';
      btn.textContent = String(idx + 1);
      if (idx === currentIdx) btn.classList.add('is-current');
      const rec = state.answers[q.id];
      if (rec) btn.classList.add(rec.isCorrect ? 'is-correct' : 'is-wrong');
      btn.addEventListener('click', () => {
        currentIdx = idx;
        multiDraft.clear();
        peekCurrent = false;
        dlgSheet.close();
        render();
      });
      frag.appendChild(btn);
    });
    elSheetGrid.appendChild(frag);
    dlgSheet.showModal();
    const activeCell = elSheetGrid.querySelector('.is-current');
    if (activeCell) activeCell.scrollIntoView({ block: 'center' });
  }

  // 导出错题本为附带解析的 A4 矢量 PDF（调用原生打印）
  function exportWrongBookPDF() {
    const wrongEntries = allQuestions
      .filter((q) => state.wrongBook[q.id])
      .sort((a, b) => (state.wrongBook[b.id].count || 0) - (state.wrongBook[a.id].count || 0));

    if (wrongEntries.length === 0) {
      showToast('错题本为空，暂无错题可导出');
      return;
    }

    elPrintRoot.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'print-header';
    const h1 = document.createElement('h1');
    h1.textContent = '毛概错题本整理（含答案与解析）';
    const metaP = document.createElement('p');
    const dateStr = new Date().toLocaleDateString('zh-CN');
    const typeCounts = {};
    for (const q of wrongEntries) {
      const label = TYPE_LABELS[q.type] || q.type;
      typeCounts[label] = (typeCounts[label] || 0) + 1;
    }
    const breakdown = Object.entries(typeCounts)
      .map(([k, v]) => `${k} ${v} 题`)
      .join(' · ');
    metaP.textContent = `导出日期：${dateStr} ｜ 共 ${wrongEntries.length} 道错题（${breakdown}）｜ 按错误次数从高到低排序`;
    header.append(h1, metaP);
    elPrintRoot.appendChild(header);

    const frag = document.createDocumentFragment();
    wrongEntries.forEach((q, idx) => {
      const info = state.wrongBook[q.id];
      const item = document.createElement('article');
      item.className = 'print-item';

      const head = document.createElement('div');
      head.className = 'print-item-head';
      const leftMeta = document.createElement('span');
      const srcLabel = SOURCE_SHORT[q.source] || q.sourceName || q.source;
      leftMeta.textContent = `${idx + 1}. [${TYPE_LABELS[q.type] || q.type}] ${srcLabel} · ${q.chapter}`;
      const rightMeta = document.createElement('span');
      rightMeta.className = 'print-badge-err';
      rightMeta.textContent = `累计错 ${info.count || 1} 次`;
      head.append(leftMeta, rightMeta);
      item.appendChild(head);

      const stem = document.createElement('p');
      stem.className = 'print-stem';
      stem.textContent = q.question;
      item.appendChild(stem);

      const ansSet = new Set(q.answer);
      if (q.options && q.options.length > 0) {
        const ul = document.createElement('ul');
        ul.className = 'print-opts';
        for (const o of q.options) {
          const li = document.createElement('li');
          const isAns = ansSet.has(o.key);
          if (isAns) li.className = 'is-ans';
          li.textContent = `${o.key}. ${o.text}${isAns ? '  ✓' : ''}`;
          ul.appendChild(li);
        }
        item.appendChild(ul);
      }

      const ansP = document.createElement('p');
      ansP.className = 'print-ans';
      ansP.textContent = `正确答案：${formatAnswerDisplay(q)}`;
      item.appendChild(ansP);

      if (q.explanation) {
        const expDiv = document.createElement('div');
        expDiv.className = 'print-exp';
        expDiv.textContent = `解析：${q.explanation}`;
        item.appendChild(expDiv);
      }

      frag.appendChild(item);
    });

    elPrintRoot.appendChild(frag);
    if (dlgSettings.open) dlgSettings.close();
    window.print();
  }

  // 导出与导入
  function exportProgress() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const date = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `maogai-progress-${date}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出进度文件');
  }

  function importProgress(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== 'object' || !parsed.answers) {
          throw new Error('格式无效');
        }
        state = {
          ...defaultState(),
          ...parsed,
          settings: { ...defaultState().settings, ...(parsed.settings || {}) },
          lastQuestionId: { ...defaultState().lastQuestionId, ...(parsed.lastQuestionId || {}) },
        };
        saveState();
        syncSettingsUI();
        rebuildList(false);
        showToast('进度导入成功 ✓');
      } catch {
        showToast('导入失败：文件格式不正确');
      }
    };
    reader.readAsText(file);
  }

  // 同步码编码与恢复（UTF-8 Base64，便于复制到微信/备忘录）
  function encodeSyncCode(obj) {
    const json = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return 'MGQ1:' + btoa(bin);
  }

  function decodeSyncCode(code) {
    const trimmed = String(code || '').trim();
    const payload = trimmed.startsWith('MGQ1:') ? trimmed.slice(5) : trimmed;
    const bin = atob(payload);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json);
  }

  async function copySyncCode() {
    const code = encodeSyncCode(state);
    try {
      await navigator.clipboard.writeText(code);
      showToast('同步码已复制，可粘贴到备忘录或微信保存 ✓');
    } catch {
      window.prompt('复制下面同步码并妥善保存：', code);
    }
  }

  function restoreFromSyncCode() {
    const input = window.prompt('请粘贴之前保存的同步码（以 MGQ1: 开头）：');
    if (!input) return;
    try {
      const parsed = decodeSyncCode(input);
      if (!parsed || typeof parsed !== 'object' || !parsed.answers) {
        throw new Error('invalid');
      }
      state = {
        ...defaultState(),
        ...parsed,
        settings: { ...defaultState().settings, ...(parsed.settings || {}) },
        lastQuestionId: { ...defaultState().lastQuestionId, ...(parsed.lastQuestionId || {}) },
      };
      saveState();
      syncSettingsUI();
      rebuildList(false);
      showToast('已通过同步码恢复错题本与进度 ✓');
    } catch {
      showToast('同步码无效或已损坏，请检查是否完整复制');
    }
  }

  function syncSettingsUI() {
    $('setting-hide-stats').checked = Boolean(state.settings.hideStats);
    $('setting-auto-next').checked = Boolean(state.settings.autoNext);
    $('setting-wrong-remove').value = String(state.settings.wrongRemoveStreak);
    updateThemeButtons();
  }

  // 绑定事件
  function bindEvents() {
    // 主 Tab 切换
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.view;
        if (v === ui.view) return;
        ui.view = v;
        wrongSessionAnswers = {};
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
        rebuildChapterOptions();
        rebuildList(false);
      });
    });

    // 专题板块切换
    elSectionBar.querySelectorAll('.section-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const sec = pill.dataset.section;
        if (sec === ui.section) return;
        ui.section = sec;
        ui.source = 'all';
        ui.chapter = 'all';
        elFilterSource.value = 'all';
        elSectionBar.querySelectorAll('.section-pill').forEach((p) => p.classList.toggle('is-active', p === pill));
        rebuildChapterOptions();
        rebuildList(false);
      });
    });

    elFilterSource.addEventListener('change', () => {
      ui.source = elFilterSource.value;
      rebuildChapterOptions();
      rebuildList(false);
    });

    elFilterChapter.addEventListener('change', () => {
      ui.chapter = elFilterChapter.value;
      rebuildList(false);
    });

    elFilterType.addEventListener('change', () => {
      ui.type = elFilterType.value;
      rebuildList(false);
    });

    let searchTimer = null;
    elFilterSearch.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        ui.search = elFilterSearch.value;
        rebuildList(false);
      }, 180);
    });

    elBtnOrder.addEventListener('click', () => {
      ui.random = !ui.random;
      elBtnOrder.classList.toggle('is-on', ui.random);
      elBtnOrder.textContent = ui.random ? '随机' : '顺序';
      rebuildList(false);
    });

    elBtnStudyMode.addEventListener('click', () => {
      ui.studyMode = !ui.studyMode;
      elBtnStudyMode.classList.toggle('is-on', ui.studyMode);
      elBtnStudyMode.textContent = ui.studyMode ? '背题模式' : '刷题模式';
      render();
    });

    elBtnUnanswered.addEventListener('click', () => {
      ui.unansweredOnly = !ui.unansweredOnly;
      elBtnUnanswered.classList.toggle('is-on', ui.unansweredOnly);
      elBtnUnanswered.textContent = ui.unansweredOnly ? '仅未做' : '全部';
      rebuildList(false);
    });

    elBtnMultiSubmit.addEventListener('click', submitMultiple);
    elBtnFillCheck.addEventListener('click', checkFillAnswer);
    elFillInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        checkFillAnswer();
      }
    });

    elBtnFillReveal.addEventListener('click', () => {
      peekCurrent = true;
      render();
    });

    elBtnFillOk.addEventListener('click', () => {
      const q = filteredList[currentIdx];
      if (!q) return;
      recordResult(q, [elFillInput.value.trim() || '自评答对'], true);
      peekCurrent = false;
      render();
    });

    elBtnFillErr.addEventListener('click', () => {
      const q = filteredList[currentIdx];
      if (!q) return;
      recordResult(q, [elFillInput.value.trim() || '自评答错'], false);
      peekCurrent = false;
      render();
    });

    elBtnPrev.addEventListener('click', () => goRelative(-1));
    elBtnNext.addEventListener('click', () => goRelative(1));

    elBtnFav.addEventListener('click', () => {
      const q = filteredList[currentIdx];
      if (!q) return;
      const idx = state.favorites.indexOf(q.id);
      if (idx >= 0) {
        state.favorites.splice(idx, 1);
        showToast('已取消收藏');
      } else {
        state.favorites.push(q.id);
        showToast('已加入收藏夹 ★');
      }
      saveState();
      updateBadges();
      if (ui.view === 'favorites') rebuildList(false);
      else render();
    });

    elBtnPeek.addEventListener('click', () => {
      peekCurrent = !peekCurrent;
      render();
    });

    $('btn-export-wrong-pdf').addEventListener('click', exportWrongBookPDF);
    $('btn-export-wrong-pdf-settings').addEventListener('click', exportWrongBookPDF);

    elBtnRemoveWrong.addEventListener('click', () => {
      const q = filteredList[currentIdx];
      if (!q || !state.wrongBook[q.id]) return;
      delete state.wrongBook[q.id];
      saveState();
      showToast('已移出错题本');
      rebuildList(false);
    });

    elBtnClearWrong.addEventListener('click', () => {
      if (!confirm('确定要清空全部错题记录吗？')) return;
      state.wrongBook = {};
      saveState();
      showToast('已清空错题本');
      rebuildList(false);
    });

    $('btn-reset-filters').addEventListener('click', () => {
      ui.view = 'practice';
      ui.section = 'all';
      ui.source = 'all';
      ui.chapter = 'all';
      ui.type = 'all';
      ui.search = '';
      ui.unansweredOnly = false;
      elFilterSource.value = 'all';
      elFilterType.value = 'all';
      elFilterSearch.value = '';
      elBtnUnanswered.classList.remove('is-on');
      elBtnUnanswered.textContent = '全部';
      document.querySelectorAll('.tab-btn').forEach((b) =>
        b.classList.toggle('is-active', b.dataset.view === 'practice')
      );
      elSectionBar.querySelectorAll('.section-pill').forEach((p) =>
        p.classList.toggle('is-active', p.dataset.section === 'all')
      );
      rebuildChapterOptions();
      rebuildList(false);
    });

    // 弹窗按钮
    $('btn-sheet').addEventListener('click', openSheet);
    $('btn-settings').addEventListener('click', () => {
      syncSettingsUI();
      dlgSettings.showModal();
    });

    // 设置项
    document.querySelectorAll('#setting-theme .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => applyTheme(btn.dataset.theme));
    });

    elBtnToggleStats.addEventListener('click', () => {
      state.settings.hideStats = !state.settings.hideStats;
      saveState();
      applyStatsVisibility();
      showToast(state.settings.hideStats ? '已隐藏正确率，安心刷题' : '已显示正确率');
    });

    $('setting-hide-stats').addEventListener('change', (e) => {
      state.settings.hideStats = e.target.checked;
      saveState();
      applyStatsVisibility();
    });

    $('setting-auto-next').addEventListener('change', (e) => {
      state.settings.autoNext = e.target.checked;
      saveState();
    });

    $('setting-wrong-remove').addEventListener('change', (e) => {
      state.settings.wrongRemoveStreak = Number(e.target.value);
      saveState();
      render();
    });

    $('btn-copy-code').addEventListener('click', copySyncCode);
    $('btn-paste-code').addEventListener('click', restoreFromSyncCode);
    $('btn-export').addEventListener('click', exportProgress);
    $('btn-import').addEventListener('click', () => $('import-file').click());
    $('import-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importProgress(f);
      e.target.value = '';
    });

    $('btn-reset-answers').addEventListener('click', () => {
      if (!confirm('确定重置作答进度吗？（错题本和收藏夹将保留）')) return;
      state.answers = {};
      saveState();
      dlgSettings.close();
      rebuildList(true);
      showToast('已重置作答进度');
    });

    $('btn-reset-all').addEventListener('click', () => {
      if (!confirm('确定清空全部数据（包括进度、错题本、收藏夹）吗？此操作不可撤销。')) return;
      state = defaultState();
      saveState();
      syncSettingsUI();
      dlgSettings.close();
      rebuildList(false);
      showToast('已清空全部数据');
    });

    // 手机左右滑动切题
    let touchStartX = 0;
    let touchStartY = 0;
    elCard.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });

    elCard.addEventListener('touchend', (e) => {
      if (e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        if (dx < 0) goRelative(1);
        else goRelative(-1);
      }
    }, { passive: true });

    // 电脑键盘快捷键
    document.addEventListener('keydown', (e) => {
      if (dlgSheet.open || dlgSettings.open) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const q = filteredList[currentIdx];
      if (!q) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goRelative(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goRelative(1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (q.type === 'multiple' && !state.answers[q.id] && multiDraft.size > 0) {
          submitMultiple();
        } else {
          goRelative(1);
        }
      } else if (e.key.toLowerCase() === 's') {
        elBtnFav.click();
      } else if (q.type === 'single' || q.type === 'multiple') {
        const up = e.key.toUpperCase();
        const numIdx = Number(e.key) - 1;
        let key = null;
        if (/^[A-G]$/.test(up)) key = up;
        else if (numIdx >= 0 && numIdx < q.options.length) key = q.options[numIdx].key;
        if (key && q.options.some((o) => o.key === key)) {
          handleOptionClick(q, key);
        }
      } else if (q.type === 'judge') {
        if (e.key === '1' || e.key.toLowerCase() === 't') handleOptionClick(q, '对');
        else if (e.key === '2' || e.key.toLowerCase() === 'f') handleOptionClick(q, '错');
      }
    });
  }

  async function init() {
    setupDialogLightDismissFallback();
    requestPersistentStorage();

    // 若 localStorage 为空但 IndexedDB 中有备份，自动无感恢复
    const hasLocal =
      Object.keys(state.answers).length > 0 ||
      Object.keys(state.wrongBook).length > 0 ||
      state.favorites.length > 0;
    if (!hasLocal) {
      const backup = await loadFromIDB();
      if (backup && typeof backup === 'object' && backup.answers) {
        const hasBackupData =
          Object.keys(backup.answers || {}).length > 0 ||
          Object.keys(backup.wrongBook || {}).length > 0 ||
          (backup.favorites || []).length > 0;
        if (hasBackupData) {
          state = {
            ...defaultState(),
            ...backup,
            settings: { ...defaultState().settings, ...(backup.settings || {}) },
            lastQuestionId: { ...defaultState().lastQuestionId, ...(backup.lastQuestionId || {}) },
          };
          saveState();
          showToast('已从本地备份自动恢复错题与进度 ✓');
        }
      }
    }

    syncSettingsUI();
    bindEvents();

    if (window.QUIZ_DATA && Array.isArray(window.QUIZ_DATA.questions)) {
      allQuestions = window.QUIZ_DATA.questions;
    } else {
      try {
        const resp = await fetch('./data/questions.json');
        const data = await resp.json();
        allQuestions = data.questions || [];
      } catch {
        elStem.textContent = '题库加载失败，请确认 data/questions.js 文件完整。';
        return;
      }
    }

    rebuildChapterOptions();
    rebuildList(false);

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
