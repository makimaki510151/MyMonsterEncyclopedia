(function () {
  const state = {
    monsters: [],
    selectedId: null,
    variantId: null,
    query: "",
    category: "",
    sort: "name",
    preview: false,
    page: "bestiary",
    schoolId: null,
    magic: { schools: [] },
    arts: { items: [] },
    template: null
  };

  const urls = new Map();
  let saveTimer = 0;
  let magicTimer = 0;
  let artsTimer = 0;
  let saveChain = Promise.resolve();
  let templateTimer = 0;
  let listTimer = 0;
  let catKey = "";
  let busy = false;
  let sheetDiffs = {};
  let dbPromise = null;

  const PREF_KEY = "sw25-bestiary-pref";

  function h(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function toast(message) {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove("show"); }, 3200);
  }

  function showError(err) {
    console.error(err);
    toast(err && err.message ? err.message : "失敗しました");
  }

  function setStatus(text) {
    const el = document.getElementById("status");
    if (el) el.textContent = text;
  }

  function current() {
    if (state.page === "template") return state.template;
    return state.monsters.find(function (monster) { return monster.id === state.selectedId; }) || null;
  }

  function findSection(monster, id) {
    return monster.sections.find(function (group) { return group.id === id; }) || null;
  }

  function findItem(monster, id) {
    for (let i = 0; i < monster.sections.length; i++) {
      const item = monster.sections[i].items.find(function (entry) { return entry.id === id; });
      if (item) return item;
    }
    return null;
  }

  function findValue(monster, name) {
    for (let i = 0; i < monster.sections.length; i++) {
      const item = monster.sections[i].items.find(function (entry) { return entry.name === name && String(entry.value).trim(); });
      if (item) return item.value;
    }
    return "";
  }

  function metaOf(monster) {
    const bits = [];
    const level = findValue(monster, "レベル");
    const category = findValue(monster, "モンスター区別");
    const place = findValue(monster, "生息地");
    if (level) bits.push("Lv." + level);
    if (category) bits.push(category);
    if (place) bits.push(place);
    return bits.join("　");
  }

  function badgeText(monster) {
    const bits = [];
    const level = findValue(monster, "レベル");
    const category = findValue(monster, "モンスター区別");
    const ref = findValue(monster, "参照");
    const init = findValue(monster, "先制値");
    const hp = resourceText(monster, "HP");
    const mp = resourceText(monster, "MP");
    if (level) bits.push("Lv." + level);
    if (category) bits.push(category);
    if (init) bits.push("先制 " + init);
    if (hp) bits.push(hp);
    if (mp) bits.push(mp);
    if (ref) bits.push(ref);
    return bits.join("　");
  }

  function resourceText(monster, name) {
    for (let i = 0; i < monster.sections.length; i++) {
      const item = monster.sections[i].items.find(function (entry) { return entry.name === name; });
      if (!item) continue;
      if (item.xmlType === "numberResource" || monster.sections[i].kind === "resource") {
        if (!String(item.value).trim() && !String(item.current).trim()) return "";
        const max = item.value === "" ? "0" : item.value;
        const cur = item.current === "" ? max : item.current;
        return name + " " + cur + "/" + max;
      }
    }
    return "";
  }

  function imageUrl(monster) {
    if (!monster || !monster.image || !monster.image.blob) return "";
    const key = monster.id + ":" + (monster.image.hash || "") + ":" + monster.image.blob.size;
    const prev = urls.get(monster.id);
    if (prev && prev.key === key) return prev.url;
    if (prev) URL.revokeObjectURL(prev.url);
    const url = URL.createObjectURL(monster.image.blob);
    urls.set(monster.id, { key: key, url: url });
    return url;
  }

  function clearUrl(id) {
    const prev = urls.get(id);
    if (prev) URL.revokeObjectURL(prev.url);
    urls.delete(id);
  }

  function visibleMonsters() {
    const query = state.query.trim().toLowerCase();
    const list = state.monsters.filter(function (monster) {
      if (state.category && findValue(monster, "モンスター区別") !== state.category) return false;
      if (!query) return true;
      return haystack(monster).includes(query);
    });
    list.sort(compareMonsters);
    return list;
  }

  function haystack(monster) {
    const parts = [monster.name];
    monster.sections.forEach(function (group) {
      parts.push(group.name);
      group.items.forEach(function (item) {
        parts.push(item.name, item.value);
      });
    });
    (monster.variants || []).forEach(function (variant) {
      parts.push(variant.label);
      Object.keys(variant.items || {}).forEach(function (id) {
        const over = variant.items[id];
        if (over.value != null) parts.push(over.value);
        if (over.current != null) parts.push(over.current);
      });
    });
    return parts.join("\n").toLowerCase();
  }

  function compareMonsters(a, b) {
    if (state.sort === "level") {
      const diff = (parseInt(findValue(a, "レベル"), 10) || 0) - (parseInt(findValue(b, "レベル"), 10) || 0);
      if (diff) return diff;
    }
    if (state.sort === "updated") return (b.updatedAt || 0) - (a.updatedAt || 0);
    return (a.name || "").localeCompare(b.name || "", "ja");
  }

  function ensureSelection() {
    const exists = state.selectedId && state.monsters.some(function (monster) { return monster.id === state.selectedId; });
    if (exists) {
      ensureVariant();
      return;
    }
    state.variantId = null;
    const visible = visibleMonsters();
    state.selectedId = (visible[0] || state.monsters[0] || {}).id || null;
  }

  function renderCategoryOptions() {
    const cats = [];
    state.monsters.forEach(function (monster) {
      const value = findValue(monster, "モンスター区別");
      if (value && cats.indexOf(value) < 0) cats.push(value);
    });
    cats.sort(function (a, b) { return a.localeCompare(b, "ja"); });
    const key = cats.join("\n");
    const sel = document.getElementById("category");
    if (key !== catKey) {
      catKey = key;
      const html = ['<option value="">すべての区別</option>'].concat(cats.map(function (cat) {
        return '<option value="' + h(cat) + '">' + h(cat) + "</option>";
      }));
      sel.innerHTML = html.join("");
    }
    const has = Array.from(sel.options).some(function (option) { return option.value === state.category; });
    sel.value = has ? state.category : "";
    if (!has) state.category = "";
  }

  function variantButtons(monster) {
    return (monster.variants || []).map(function (variant) {
      const selected = monster.id === state.selectedId && variant.id === state.variantId;
      return '<button type="button" class="variant-item' + (selected ? " is-selected" : "") + '" data-id="' + h(monster.id) + '" data-variant="' + h(variant.id) + '" aria-current="' + (selected ? "true" : "false") + '">'
        + '<span class="vi-mark">差分</span>'
        + '<span class="mi-text"><span class="mi-name">' + h(variant.label || "差分") + '</span><span class="mi-meta">' + h(diffSummary(monster, variant)) + "</span></span>"
        + "</button>";
    }).join("");
  }

  function visibleSchools() {
    const query = state.query.trim().toLowerCase();
    return state.magic.schools.filter(function (school) {
      if (!query) return true;
      if ((school.name || "").toLowerCase().includes(query)) return true;
      return school.spells.some(function (spell) {
        return [spell.name, spell.chat, spell.buff, spell.level].join("\n").toLowerCase().includes(query);
      });
    });
  }

  function renderMagicList() {
    const scroller = document.getElementById("list");
    const top = scroller.scrollTop;
    const rows = visibleSchools();
    const count = document.getElementById("count");
    count.textContent = rows.length === state.magic.schools.length
      ? state.magic.schools.length + " 系統"
      : rows.length + " / " + state.magic.schools.length + " 系統";
    const box = document.getElementById("list-items");
    if (!state.schoolId || !state.magic.schools.some(function (school) { return school.id === state.schoolId; })) {
      state.schoolId = (rows[0] || state.magic.schools[0] || {}).id || null;
    }
    if (!rows.length) {
      box.innerHTML = '<p class="empty-list">' + (state.magic.schools.length ? "該当する系統はありません。" : "まだ系統がありません。") + "</p>";
    } else {
      box.innerHTML = rows.map(function (school) {
        const selected = school.id === state.schoolId;
        return '<button type="button" class="monster-item' + (selected ? " is-selected" : "") + '" data-school="' + h(school.id) + '" aria-current="' + (selected ? "true" : "false") + '">'
          + '<span class="thumb"><span>魔</span></span>'
          + '<span class="mi-text"><span class="mi-name">' + h(school.name || "（無名の系統）") + '</span><span class="mi-meta">' + school.spells.length + " 呪文</span></span>"
          + "</button>";
      }).join("");
    }
    scroller.scrollTop = top;
  }

  function renderMagic() {
    const main = document.getElementById("main");
    main.classList.remove("is-preview");
    const school = currentSchool();
    document.title = school && school.name ? school.name + " - 魔法" : "魔法 - SW2.5 モンスター図鑑";
    if (!school) {
      main.innerHTML = '<div class="empty-sheet"><h2>魔法データ</h2><p>系統ごとに呪文を登録します。モンスターのシートで系統へチェックを入れ、レベルを書くと、そのレベルまでの呪文がチャットパレットとバフパレットに分かれます。書き出した JSON は、ほかの人の図鑑へ読み込めます。</p><button type="button" class="btn btn-primary" data-action="add-school">系統を追加</button> <button type="button" class="btn" data-action="import">JSONを読み込む</button></div>';
      return;
    }
    const spells = school.spells.map(function (spell, index) {
      const last = index === school.spells.length - 1;
      return '<div class="spell-row">'
        + '<input class="num" data-bind="spell-level" data-spell="' + h(spell.id) + '" value="' + h(spell.level) + '" inputmode="numeric" placeholder="1" aria-label="呪文レベル">'
        + '<input data-bind="spell-name" data-spell="' + h(spell.id) + '" value="' + h(spell.name) + '" placeholder="呪文名" aria-label="呪文名">'
        + '<div class="spell-chat">'
        + '<textarea data-bind="spell-chat" data-spell="' + h(spell.id) + '" rows="2" placeholder="2d+5 【呪文名】" aria-label="チャットパレット">' + h(spell.chat) + "</textarea>"
        + '<label class="mini"><input type="checkbox" data-bind="spell-power" data-spell="' + h(spell.id) + '" ' + checkedAttr(!!spell.chatPower) + ">魔力を足す</label>"
        + "</div>"
        + '<textarea data-bind="spell-buff" data-spell="' + h(spell.id) + '" rows="2" placeholder="呪文名 効果 3" aria-label="バフパレット">' + h(spell.buff) + "</textarea>"
        + '<div class="row-tools">'
        + '<button type="button" class="icon-btn" data-action="up-spell" data-spell="' + h(spell.id) + '" title="上へ" ' + (index === 0 ? "disabled" : "") + ">↑</button>"
        + '<button type="button" class="icon-btn" data-action="down-spell" data-spell="' + h(spell.id) + '" title="下へ" ' + (last ? "disabled" : "") + ">↓</button>"
        + '<button type="button" class="icon-btn" data-action="del-spell" data-spell="' + h(spell.id) + '" title="削除">×</button>'
        + "</div></div>";
    }).join("");
    main.innerHTML = '<article class="sheet" id="sheet">'
      + '<div class="sheet-actions">'
      + '<button type="button" class="btn btn-primary" data-action="add-spell">呪文を追加</button>'
      + '<button type="button" class="btn" data-action="add-school">系統を追加</button>'
      + '<button type="button" class="btn" data-action="export-magic">魔法JSONを書き出す</button>'
      + '<button type="button" class="btn btn-danger" data-action="del-school">この系統を削除</button>'
      + "</div>"
      + '<input class="name-hero" data-bind="school-name" value="' + h(school.name) + '" placeholder="真語魔法" aria-label="系統名">'
      + '<p class="hint">チャットの文面には魔力を書かず、乗せる呪文だけ「魔力を足す」にチェックします。バフはバフ欄へ。そこが空で、チャットが「名前 効果 3」の形ならバフパレットにも入ります。</p>'
      + '<div class="spell-head"><span>Lv</span><span>名前</span><span>チャット</span><span>バフ</span></div>'
      + (spells || '<p class="empty-sec">まだ呪文がありません。</p>')
      + "</article>";
    tuneTabOrder();
  }

  function scheduleMagicSave() {
    clearTimeout(magicTimer);
    magicTimer = setTimeout(function () {
      dbSetMeta("magic", state.magic).then(function () {
        setStatus("このブラウザに保存済み");
      }).catch(function (err) {
        console.error(err);
        setStatus("保存に失敗");
        toast("魔法データの保存に失敗しました");
      });
    }, 280);
  }

  function refreshSchoolRow(school) {
    const el = document.querySelector('.monster-item[data-school="' + CSS.escape(school.id) + '"]');
    if (!el) return;
    el.querySelector(".mi-name").textContent = school.name || "（無名の系統）";
    el.querySelector(".mi-meta").textContent = school.spells.length + " 呪文";
  }

  function onMagicInput(t) {
    const school = currentSchool();
    if (!school || !t.dataset) return;
    const bind = t.dataset.bind || "";
    if (bind === "school-name") {
      school.name = t.value;
      refreshSchoolRow(school);
      document.title = (school.name || "魔法") + " - 魔法";
      setStatus("保存しています…");
      scheduleMagicSave();
      return;
    }
    if (!t.dataset.spell) return;
    const spell = school.spells.find(function (item) { return item.id === t.dataset.spell; });
    if (!spell) return;
    if (bind === "spell-level") spell.level = t.value;
    else if (bind === "spell-name") spell.name = t.value;
    else if (bind === "spell-chat") spell.chat = t.value;
    else if (bind === "spell-power") spell.chatPower = t.checked;
    else if (bind === "spell-buff") spell.buff = t.value;
    else return;
    refreshSchoolRow(school);
    setStatus("保存しています…");
    scheduleMagicSave();
  }

  function renderList() {
    const search = document.getElementById("search");
    const placeholders = { magic: "系統・呪文で検索", arts: "練技で検索", template: "初期形式を編集中" };
    if (search) search.placeholder = placeholders[state.page] || "名前・生息地・能力で検索";
    document.getElementById("app").classList.toggle("is-magic", state.page === "magic" || state.page === "arts" || state.page === "template");
    const mode = document.getElementById("magic-mode");
    if (mode) {
      mode.classList.toggle("is-on", state.page === "magic");
      mode.setAttribute("aria-pressed", state.page === "magic" ? "true" : "false");
    }
    const artsMode = document.getElementById("arts-mode");
    if (artsMode) {
      artsMode.classList.toggle("is-on", state.page === "arts");
      artsMode.setAttribute("aria-pressed", state.page === "arts" ? "true" : "false");
    }
    const templateMode = document.getElementById("template-mode");
    if (templateMode) {
      templateMode.classList.toggle("is-on", state.page === "template");
      templateMode.setAttribute("aria-pressed", state.page === "template" ? "true" : "false");
    }
    if (state.page === "magic") {
      renderMagicList();
      return;
    }
    if (state.page === "arts") {
      renderArtsList();
      return;
    }
    if (state.page === "template") {
      const count = document.getElementById("count");
      if (count) count.textContent = "初期形式";
      const box = document.getElementById("list-items");
      if (box) box.innerHTML = '<p class="empty-list">新しいモンスターを追加したときに、最初から入る欄です。右の画面で項目名や初期値を書き換えられます。</p>';
      return;
    }
    const scroller = document.getElementById("list");
    const top = scroller.scrollTop;
    renderCategoryOptions();
    const rows = visibleMonsters();
    const count = document.getElementById("count");
    const diffs = rows.reduce(function (sum, monster) { return sum + ((monster.variants && monster.variants.length) || 0); }, 0);
    const bodyCount = rows.length === state.monsters.length
      ? state.monsters.length + " 体"
      : rows.length + " / " + state.monsters.length + " 体";
    count.textContent = diffs ? bodyCount + "・差分 " + diffs : bodyCount;
    const box = document.getElementById("list-items");
    if (!rows.length) {
      box.innerHTML = '<p class="empty-list">' + (state.monsters.length ? "該当するモンスターはいません。" : "まだいません。右上から追加できます。") + "</p>";
    } else {
      box.innerHTML = rows.map(function (monster) {
        const url = imageUrl(monster);
        const thumb = url
          ? '<img alt="" draggable="false" src="' + h(url) + '">'
          : "<span>" + h((monster.name || "？").slice(0, 1)) + "</span>";
        const selected = monster.id === state.selectedId && !state.variantId;
        return '<div class="monster-block">'
          + '<button type="button" class="monster-item' + (selected ? " is-selected" : "") + '" data-id="' + h(monster.id) + '" aria-current="' + (selected ? "true" : "false") + '">'
          + '<span class="thumb">' + thumb + "</span>"
          + '<span class="mi-text"><span class="mi-name">' + h(monster.name || "（名前なし）") + '</span><span class="mi-meta">' + h(metaOf(monster)) + "</span></span>"
          + "</button>"
          + variantButtons(monster)
          + "</div>";
      }).join("");
    }
    scroller.scrollTop = top;
  }

  function refreshListItem(monster) {
    const el = document.querySelector('.monster-item[data-id="' + CSS.escape(monster.id) + '"]');
    if (!el) return;
    el.querySelector(".mi-name").textContent = monster.name || "（名前なし）";
    el.querySelector(".mi-meta").textContent = metaOf(monster);
    if (monster.id === state.selectedId) {
      const variant = activeVariant(monster);
      const titleName = variant
        ? (monster.name ? monster.name + "（" + (variant.label || "差分") + "）" : (variant.label || "差分"))
        : monster.name;
      document.title = titleName ? titleName + " - SW2.5 モンスター図鑑" : "SW2.5 モンスター図鑑";
    }
  }

  function refreshBadges(monster) {
    const el = document.getElementById("badges");
    if (el) el.textContent = badgeText(monster);
  }

  function normalizeCatalog(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const schools = Array.isArray(source.schools) ? source.schools : [];
    return {
      schools: schools.filter(function (school) {
        return school && typeof school === "object";
      }).map(function (school) {
        const spells = Array.isArray(school.spells) ? school.spells : [];
        return {
          id: school.id || MonsterXml.uid(),
          name: school.name == null ? "" : String(school.name),
          spells: spells.filter(function (spell) {
            return spell && typeof spell === "object";
          }).map(function (spell) {
            return {
              id: spell.id || MonsterXml.uid(),
              level: spell.level == null ? "" : String(spell.level),
              name: spell.name == null ? "" : String(spell.name),
              chat: spell.chat == null ? "" : String(spell.chat),
              chatPower: !!spell.chatPower,
              buff: spell.buff == null ? "" : String(spell.buff)
            };
          })
        };
      })
    };
  }

  function currentSchool() {
    return state.magic.schools.find(function (school) { return school.id === state.schoolId; }) || null;
  }

  function tidyLines(lines) {
    const out = [];
    let blanks = 0;
    lines.forEach(function (line) {
      if (!String(line).trim()) {
        blanks += 1;
        if (blanks <= 1) out.push("");
        return;
      }
      blanks = 0;
      out.push(line);
    });
    while (out.length && !out[out.length - 1].trim()) out.pop();
    while (out.length && !out[0].trim()) out.shift();
    return out.join("\n");
  }

  function stripMarked(text, marker, stopAtNextHeading) {
    const lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n");
    let guard = 0;
    while (guard < 8) {
      const index = lines.findIndex(function (line) { return line.trim() === marker; });
      if (index < 0) break;
      let end = lines.length;
      if (stopAtNextHeading) {
        for (let i = index + 1; i < lines.length; i++) {
          const mark = lines[i].trim();
          if (mark.indexOf("###") === 0 && mark !== marker) {
            end = i;
            break;
          }
        }
      }
      lines.splice(index, end - index);
      guard += 1;
    }
    return tidyLines(lines);
  }

  function stripMagic(text) {
    return stripMarked(text, "###魔法", true);
  }

  function stripGeneratedChat(text) {
    return stripMarked(stripMarked(text, "###魔法", true), "###練技", true);
  }

  function stripBuffGenerated(text) {
    let next = stripMarked(text, "###魔法", true);
    next = stripMarked(next, "//ここから魔法", false);
    return stripMarked(next, "//ここから練技", false);
  }

  function insertBlock(base, lines, before, heading) {
    if (!lines.length) return base;
    const block = (heading || "###魔法") + "\n" + lines.join("\n");
    if (!base) return block;
    const rows = base.split("\n");
    const index = before ? rows.findIndex(function (line) { return line.trim() === before; }) : -1;
    if (index < 0) return base + "\n\n" + block;
    const above = rows.slice(0, index);
    while (above.length && !above[above.length - 1].trim()) above.pop();
    const below = rows.slice(index);
    while (below.length && !below[0].trim()) below.shift();
    return (above.length ? above.join("\n") + "\n\n" : "") + block + "\n\n" + below.join("\n");
  }

  function powerToken(power) {
    const text = String(power == null ? "" : power).trim();
    if (!/^[+-]?\d+$/.test(text)) return "";
    const n = parseInt(text, 10);
    return n < 0 ? String(n) : "+" + n;
  }

  function applyMagicPower(line, power) {
    const token = powerToken(power);
    if (!token) return line;
    const match = line.match(/^(\s*)(\d*)d(\d*)/i) || line.match(/^(\s*)k(\d+)/i);
    if (!match) return token + " " + line;
    return line.slice(0, match[0].length) + token + line.slice(match[0].length);
  }

  function firstInt(value) {
    const text = String(value == null ? "" : value).replace(/[０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
    const match = text.match(/\d+/);
    return match ? parseInt(match[0], 10) : null;
  }

  function spellAllowed(spell, max) {
    const level = firstInt(spell.level);
    if (level == null) return true;
    return level >= 1 && level <= max;
  }

  function isBuffLine(line) {
    const text = String(line || "").trim();
    if (!text || text.indexOf("//") === 0 || text.indexOf("#") === 0) return false;
    if (/[【】]/.test(text)) return false;
    if (/^(?:\d*d\d*|k\d+)/i.test(text)) return false;
    if (/^[^/\s]+\/[^/]+\/\s*(?:\d+|永続)\s*$/.test(text)) return true;
    const parts = text.split(/[\s\u3000]+/);
    return parts.length >= 2 && /^(?:\d+|永続)$/.test(parts[parts.length - 1]);
  }

  function buffSource(spell) {
    const buff = String(spell.buff || "").replace(/\r\n/g, "\n").trim();
    if (buff) return String(spell.buff).replace(/\r\n/g, "\n");
    return String(spell.chat || "").replace(/\r\n/g, "\n").split("\n").filter(isBuffLine).join("\n");
  }

  function normalizeBuffLine(line) {
    return String(line).replace(/\u3000/g, " ").replace(/[０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
  }

  function magicLines(monster, kind) {
    if (!monster) return [];
    const picks = {};
    (monster.magics || []).forEach(function (pick) {
      if (!pick || !pick.on) return;
      const level = firstInt(pick.level);
      if (!level || level < 1) return;
      picks[pick.schoolId] = pick;
    });
    const out = [];
    state.magic.schools.forEach(function (school) {
      const pick = picks[school.id];
      if (!pick) return;
      const max = firstInt(pick.level);
      const rows = school.spells.filter(function (spell) {
        if (!spellAllowed(spell, max)) return false;
        if (kind === "buff") return buffSource(spell).trim();
        return String(spell.chat || "").trim();
      });
      if (!rows.length && kind !== "chat") return;
      rows.sort(function (a, b) {
        const diff = (firstInt(a.level) || 0) - (firstInt(b.level) || 0);
        if (diff) return diff;
        return school.spells.indexOf(a) - school.spells.indexOf(b);
      });
      if (out.length) out.push("");
      const schoolName = school.name || "魔法";
      if (kind === "chat") out.push("2d" + powerToken(pick.power) + " 【" + schoolName + "行使】");
      if (!rows.length) return;
      out.push("//" + schoolName);
      rows.forEach(function (spell) {
        const source = kind === "buff" ? buffSource(spell) : String(spell.chat || "");
        source.replace(/\r\n/g, "\n").split("\n").forEach(function (line) {
          if (!line.trim()) return;
          if (kind === "chat") out.push(spell.chatPower ? applyMagicPower(line, pick.power) : line);
          else out.push(normalizeBuffLine(line));
        });
      });
    });
    return out;
  }

  function acquiredArtIds(monster) {
    const on = {};
    (monster && monster.arts || []).forEach(function (id) { on[id] = true; });
    return on;
  }

  function artPlain(text) {
    return String(text == null ? "" : text).replace(/\u3000/g, " ").replace(/[０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    }).trim();
  }

  function artPaletteLine(item, kind) {
    const name = artPlain(item.name);
    const effect = artPlain(item.effect);
    if (!name || !effect) return "";
    const rounds = artPlain(item.rounds) || "3";
    if (kind === "buff") return name + " " + effect + " " + rounds;
    return "&" + name.replace(/\//g, "／") + "/" + effect.replace(/\//g, "／") + "/" + rounds;
  }

  function artLines(monster, kind) {
    if (!monster) return [];
    const on = acquiredArtIds(monster);
    const rows = state.arts.items.filter(function (item) {
      return on[item.id] && artPaletteLine(item, kind);
    });
    rows.sort(function (a, b) {
      const diff = (firstInt(a.level) || 0) - (firstInt(b.level) || 0);
      if (diff) return diff;
      return state.arts.items.indexOf(a) - state.arts.items.indexOf(b);
    });
    const out = [];
    let last = null;
    rows.forEach(function (item) {
      const level = firstInt(item.level);
      const label = level == null ? "練技" : "Lv" + level;
      if (label !== last) {
        if (out.length) out.push("");
        out.push("//" + label);
        last = label;
      }
      out.push(artPaletteLine(item, kind));
    });
    return out;
  }

  function paletteChat(monster) {
    if (!monster) return "";
    const base = monster.chatCustom == null ? MonsterXml.autoChat(monster) : monster.chatCustom;
    const head = stripGeneratedChat(base);
    const withArts = insertBlock(head, artLines(monster, "chat"), "###戦利品", "###練技");
    return insertBlock(withArts, magicLines(monster, "chat"), "###戦利品", "###魔法");
  }

  function paletteBuff(monster) {
    if (!monster) return "";
    const base = monster.buffPalette == null ? MonsterXml.defaultBuffPalette : monster.buffPalette;
    let text = stripBuffGenerated(base);
    const arts = artLines(monster, "buff");
    const magic = magicLines(monster, "buff");
    if (arts.length) text = (text ? text + "\n\n" : "") + "//ここから練技\n" + arts.join("\n");
    if (magic.length) text = (text ? text + "\n\n" : "") + "//ここから魔法\n" + magic.join("\n");
    return text;
  }

  function magicNote(monster) {
    const chat = magicLines(monster, "chat").filter(function (line) { return line && line.indexOf("//") !== 0; }).length;
    const buff = magicLines(monster, "buff").filter(function (line) { return line && line.indexOf("//") !== 0; }).length;
    if (!chat && !buff) return "系統にチェックを入れ、レベルと魔力を書くと、そのレベルまでの呪文がチャットパレットとバフパレットに入ります。";
    return "チャットパレットに" + chat + "行、バフパレットに" + buff + "行を入れています。魔力を足す呪文は、ここに書いた魔力が実数で足されます。";
  }

  function magicSection(monster) {
    const schools = state.magic.schools;
    if (!schools.length) {
      return '<section class="sec magic-sec"><h2 class="sec-label">魔法</h2><p class="hint">魔法データはまだありません。右上の「魔法」から、系統と呪文を登録できます。</p></section>';
    }
    const rows = schools.map(function (school) {
      const pick = (monster.magics || []).find(function (item) { return item.schoolId === school.id; }) || { on: false, level: "", power: "" };
      const label = (school.name || "（無名の系統）") + "（" + school.spells.length + "）";
      const schoolName = school.name || "魔法";
      return '<div class="magic-pick">'
        + '<label class="magic-check"><input type="checkbox" data-bind="magic-on" data-school="' + h(school.id) + '" ' + checkedAttr(!!pick.on) + " " + disAttr() + ">"
        + '<span class="magic-name">' + h(label) + "</span></label>"
        + '<input class="num" data-bind="magic-level" data-school="' + h(school.id) + '" value="' + h(pick.level) + '" inputmode="numeric" placeholder="5" aria-label="' + h(schoolName + "のレベル") + '" ' + lockAttr() + ">"
        + "<span>レベル</span>"
        + '<input class="num" data-bind="magic-power" data-school="' + h(school.id) + '" value="' + h(pick.power || "") + '" inputmode="numeric" placeholder="12" aria-label="' + h(schoolName + "の魔力") + '" ' + lockAttr() + ">"
        + "<span>魔力</span>"
        + "</div>";
    }).join("");
    return '<section class="sec magic-sec"><div class="sec-head"><h2 class="sec-label">魔法</h2></div>'
      + rows
      + '<p class="hint" id="magic-note">' + h(magicNote(monster)) + "</p></section>";
  }

  function artNote(monster) {
    const chat = artLines(monster, "chat").filter(function (line) { return line && line.indexOf("//") !== 0; }).length;
    const buff = artLines(monster, "buff").filter(function (line) { return line && line.indexOf("//") !== 0; }).length;
    if (!chat && !buff) return "チェックした練技は、チャットに &名前/効果/3、バフに 名前 効果 3 で入ります。同じレベルでも、チェックしていない練技は入りません。";
    return "チャットパレットに" + chat + "行、バフパレットに" + buff + "行を入れています。";
  }

  function artsSection(monster) {
    const items = state.arts.items;
    if (!items.length) {
      return '<section class="sec arts-sec"><h2 class="sec-label">練技</h2><p class="hint">練技データはまだありません。右上の「練技」から登録できます。</p></section>';
    }
    const on = acquiredArtIds(monster);
    const ordered = items.slice().sort(function (a, b) {
      const diff = (firstInt(a.level) || 0) - (firstInt(b.level) || 0);
      if (diff) return diff;
      return items.indexOf(a) - items.indexOf(b);
    });
    let last = "\0";
    const rows = ordered.map(function (item) {
      const level = firstInt(item.level);
      const label = level == null ? "レベルなし" : "Lv" + level;
      const head = label === last ? "" : '<p class="art-level">' + h(label) + "</p>";
      last = label;
      const name = item.name || "（無名の練技）";
      return head + '<label class="magic-check art-check"><input type="checkbox" data-bind="art-on" data-art="' + h(item.id) + '" ' + checkedAttr(!!on[item.id]) + " " + disAttr() + ">"
        + '<span class="magic-name">' + h(name) + "</span></label>";
    }).join("");
    return '<section class="sec arts-sec"><div class="sec-head"><h2 class="sec-label">練技</h2></div>'
      + '<div class="art-list">' + rows + "</div>"
      + '<p class="hint" id="art-note">' + h(artNote(monster)) + "</p></section>";
  }

  function refreshChat(monster) {
    const area = document.getElementById("chat-text");
    const view = viewing(monster);
    if (!area || !view || document.activeElement === area) return;
    area.value = paletteChat(view);
  }

  function refreshBuff(monster) {
    const area = document.querySelector('#sheet [data-bind="buffPalette"]');
    const view = viewing(monster);
    if (!area || !view || document.activeElement === area) return;
    area.value = paletteBuff(view);
  }

  function placeholderFor(name) {
    const map = {
      "レベル": "3",
      "打撃点": "2d+3",
      "攻撃方法": "牙",
      "移動速度": "16(四足)/-",
      "参照": "I p452",
      "知名度/弱点": "8/11",
      "防護": "2",
      "弱点": "物理ダメージ+2点",
      "特殊能力": "〇能力名",
      "生息地": "森、草原",
      "知能": "動物並み",
      "知覚": "五感",
      "反応": "敵対的",
      "言語": "なし",
      "穢れ": "0",
      "モンスター区別": "動物"
    };
    return map[name] || "";
  }

  function datalistFor(name) {
    const map = {
      "知能": "dl-intellect",
      "知覚": "dl-sense",
      "反応": "dl-reaction",
      "言語": "dl-language",
      "モンスター区別": "dl-category",
      "攻撃方法": "dl-attack"
    };
    return map[name] || "";
  }

  function isBlankItem(group, item) {
    if (group.kind === "loot" || group.kind === "notes") return !String(item.name).trim() && !String(item.value).trim();
    if (item.xmlType === "numberResource" || group.kind === "resource") {
      return !String(item.value).trim() && !String(item.current).trim();
    }
    return !String(item.value).trim();
  }

  function lockAttr() {
    return state.preview ? "readonly" : "";
  }

  function disAttr() {
    return state.preview ? "disabled" : "";
  }

  function checkedAttr(value) {
    return value ? "checked" : "";
  }

  function rowTools(group, item, index) {
    const last = index === group.items.length - 1;
    const fixed = item.name.endsWith("固定値");
    let extra = "";
    if (group.kind === "fields") {
      extra += '<label class="mini" title="同じ名前の項目と値を揃えます"><input type="checkbox" data-prop="linked" data-item="' + h(item.id) + '" ' + checkedAttr(item.linked) + " " + disAttr() + ">連動</label>";
      extra += '<label class="mini auto-fixed" title="元の能力値に7を足します" ' + (fixed ? "" : "hidden") + '><input type="checkbox" data-prop="autoFixed" data-item="' + h(item.id) + '" ' + checkedAttr(item.autoFixed) + " " + disAttr() + ">+7</label>";
      extra += '<label class="mini"><input type="checkbox" data-item="' + h(item.id) + '" data-prop="note" ' + checkedAttr(item.xmlType === "note") + " " + disAttr() + ">長文</label>";
    }
    return '<div class="row-tools edit-only">' + extra
      + '<button type="button" class="icon-btn" data-action="up-item" data-section="' + h(group.id) + '" data-item="' + h(item.id) + '" title="上へ" ' + (index === 0 ? "disabled" : "") + ">↑</button>"
      + '<button type="button" class="icon-btn" data-action="down-item" data-section="' + h(group.id) + '" data-item="' + h(item.id) + '" title="下へ" ' + (last ? "disabled" : "") + ">↓</button>"
      + '<button type="button" class="icon-btn" data-action="del-item" data-section="' + h(group.id) + '" data-item="' + h(item.id) + '" title="削除">×</button>'
      + "</div>";
  }

  function renderResource(group, item, index) {
    const blank = isBlankItem(group, item) ? " is-blank" : "";
    return '<div class="res item-row' + blank + diffClass(item) + '">'
      + '<input class="res-name" data-item="' + h(item.id) + '" data-prop="name" value="' + h(item.name) + '" placeholder="HP" aria-label="リソース名" ' + lockAttr() + ">"
      + '<label class="res-num">現在 <input class="num" data-item="' + h(item.id) + '" data-prop="current" value="' + h(item.current) + '" inputmode="decimal" aria-label="' + h(item.name || "リソース") + 'の現在値" ' + diffTitle(item, "current") + " " + lockAttr() + "></label>"
      + '<label class="res-num">最大 <input class="num" data-item="' + h(item.id) + '" data-prop="value" value="' + h(item.value) + '" inputmode="decimal" aria-label="' + h(item.name || "リソース") + 'の最大値" ' + diffTitle(item, "value") + " " + lockAttr() + "></label>"
      + rowTools(group, item, index)
      + "</div>";
  }

  function renderField(group, item, index) {
    if (item.xmlType === "numberResource") return renderResource(group, item, index);
    const blank = isBlankItem(group, item) ? " is-blank" : "";
    const list = datalistFor(item.name);
    const value = item.xmlType === "note"
      ? '<textarea data-item="' + h(item.id) + '" data-prop="value" rows="3" aria-label="' + h(item.name || "本文") + '" ' + diffTitle(item, "value") + " " + lockAttr() + ">" + h(item.value) + "</textarea>"
      : '<input data-item="' + h(item.id) + '" data-prop="value" value="' + h(item.value) + '" placeholder="' + h(placeholderFor(item.name)) + '" aria-label="' + h(item.name || "値") + '" ' + diffTitle(item, "value") + " " + (list ? 'list="' + list + '"' : "") + " " + lockAttr() + ">";
    return '<div class="kv item-row' + blank + diffClass(item) + '">'
      + '<input class="name-input" data-item="' + h(item.id) + '" data-prop="name" value="' + h(item.name) + '" placeholder="項目名" aria-label="項目名" ' + lockAttr() + ">"
      + value
      + rowTools(group, item, index)
      + "</div>";
  }

  function renderNote(group, item, index) {
    const blank = isBlankItem(group, item) ? " is-blank" : "";
    const symbols = ["〇", "▶", "☆", "💬", "△", "●"].map(function (symbol) {
      return '<button type="button" data-action="symbol" data-symbol="' + symbol + '" data-item="' + h(item.id) + '">' + symbol + "</button>";
    }).join("");
    return '<article class="action item-row' + blank + diffClass(item) + '">'
      + '<div class="action-head">'
      + '<input class="action-name" data-item="' + h(item.id) + '" data-prop="name" value="' + h(item.name) + '" placeholder="〇能力名" aria-label="能力名" ' + lockAttr() + ">"
      + '<div class="symbols edit-only">' + symbols + "</div>"
      + rowTools(group, item, index)
      + "</div>"
      + '<textarea data-item="' + h(item.id) + '" data-prop="value" rows="4" aria-label="能力の説明" ' + diffTitle(item, "value") + " " + lockAttr() + ">" + h(item.value) + "</textarea>"
      + "</article>";
  }

  function renderLoot(group, item, index) {
    const blank = isBlankItem(group, item) ? " is-blank" : "";
    return '<div class="loot item-row' + blank + diffClass(item) + '">'
      + '<input class="loot-range" data-item="' + h(item.id) + '" data-prop="name" value="' + h(item.name) + '" placeholder="2~5" aria-label="出目" ' + lockAttr() + ">"
      + '<input data-item="' + h(item.id) + '" data-prop="value" value="' + h(item.value) + '" placeholder="なし" aria-label="戦利品" ' + diffTitle(item, "value") + " " + lockAttr() + ">"
      + rowTools(group, item, index)
      + "</div>";
  }

  function renderText(group, item, index) {
    const blank = isBlankItem(group, item) ? " is-blank" : "";
    return '<div class="text-item item-row' + blank + diffClass(item) + '">'
      + '<input class="name-input" data-item="' + h(item.id) + '" data-prop="name" value="' + h(item.name) + '" placeholder="（項目名は空でも可）" aria-label="文章の名前" ' + lockAttr() + ">"
      + '<textarea data-item="' + h(item.id) + '" data-prop="value" rows="8" aria-label="説明" ' + diffTitle(item, "value") + " " + lockAttr() + ">" + h(item.value) + "</textarea>"
      + rowTools(group, item, index)
      + "</div>";
  }

  function renderItem(group, item, index) {
    if (group.kind === "resource") return renderResource(group, item, index);
    if (group.kind === "notes") return renderNote(group, item, index);
    if (group.kind === "loot") return renderLoot(group, item, index);
    if (group.kind === "text") return renderText(group, item, index);
    return renderField(group, item, index);
  }

  function addLabel(kind) {
    return {
      resource: "＋ リソースを追加",
      fields: "＋ 項目を追加",
      notes: "＋ 特殊行動を追加",
      loot: "＋ 戦利品を追加",
      text: "＋ 文章を追加"
    }[kind] || "＋ 追加";
  }

  function renderSection(group, index, total) {
    const items = group.items.map(function (item, itemIndex) {
      return renderItem(group, item, itemIndex);
    }).join("");
    let extra = "";
    if (group.kind === "fields" && (group.name === "能力" || group.items.some(function (item) {
      return item.name.startsWith("攻撃方法") || item.name.startsWith("打撃点");
    }))) {
      extra += '<button type="button" class="btn btn-quiet" data-action="add-attack" data-section="' + h(group.id) + '">攻撃欄を追加</button>';
    }
    if (group.kind === "loot") {
      extra += '<button type="button" class="btn btn-quiet" data-action="fill-loot" data-section="' + h(group.id) + '">2d6の出目を足す</button>';
    }
    if (group.kind === "notes") {
      extra += '<button type="button" class="btn btn-quiet" data-action="sync-skills" data-section="' + h(group.id) + '">見出しを特殊能力へ写す</button>';
    }
    return '<section class="sec">'
      + '<div class="sec-head">'
      + '<input class="sec-title" data-bind="section-name" data-section="' + h(group.id) + '" value="' + h(group.name) + '" aria-label="セクション名" ' + lockAttr() + ">"
      + '<div class="section-tools edit-only">'
      + '<button type="button" class="icon-btn" data-action="up-section" data-section="' + h(group.id) + '" title="セクションを上へ" ' + (index === 0 ? "disabled" : "") + ">↑</button>"
      + '<button type="button" class="icon-btn" data-action="down-section" data-section="' + h(group.id) + '" title="セクションを下へ" ' + (index === total - 1 ? "disabled" : "") + ">↓</button>"
      + '<button type="button" class="icon-btn" data-action="del-section" data-section="' + h(group.id) + '" title="セクションを削除">×</button>'
      + "</div></div>"
      + '<div class="sec-body">' + (items || '<p class="empty-sec">まだ項目がありません。</p>') + "</div>"
      + '<div class="sec-add edit-only"><button type="button" class="btn btn-quiet" data-action="add-item" data-section="' + h(group.id) + '">' + addLabel(group.kind) + "</button>" + extra + "</div>"
      + "</section>";
  }

  function renderSheet() {
    if (state.page === "template") {
      renderTemplate();
      return;
    }
    const main = document.getElementById("main");
    const monster = current();
    main.classList.toggle("is-preview", state.preview);
    if (!monster) {
      document.title = "SW2.5 モンスター図鑑";
      main.innerHTML = '<div class="empty-sheet"><h2>図鑑は空です</h2><p>新しいモンスターを追加するか、JSON・XML・ZIPを読み込んでください。</p><button type="button" class="btn btn-primary" data-action="create">新しいモンスター</button></div>';
      return;
    }
    const variant = activeVariant(monster);
    const view = project(monster, variant);
    sheetDiffs = diffMap(monster, variant);
    const titleName = variant
      ? (monster.name ? monster.name + "（" + (variant.label || "差分") + "）" : (variant.label || "差分"))
      : monster.name;
    document.title = titleName ? titleName + " - SW2.5 モンスター図鑑" : "SW2.5 モンスター図鑑";
    const url = imageUrl(monster);
    const portrait = url
      ? '<img alt="" draggable="false" src="' + h(url) + '">'
      : '<span class="portrait-placeholder">画像</span>';
    const chat = paletteChat(view);
    const buffText = paletteBuff(view);
    const chatLock = state.preview || view.chatCustom == null ? "readonly" : "";
    const sections = view.sections.map(function (group, index) {
      return renderSection(group, index, view.sections.length);
    }).join("");
    const hint = variant
      ? "色のついた欄だけが、この差分に保存されます。剣の欠片やステータスを書き換えても、本体はそのまま残ります。"
      : "項目名も中身も、そのまま書き換えて追加できます。剣の欠片やステータス違いを、差分として足せます。";

    main.innerHTML = '<article class="sheet" id="sheet">'
      + '<div class="sheet-actions">'
      + '<button type="button" class="btn btn-primary" data-action="export">' + (variant ? "この差分をXML出力" : "このモンスターをXML出力") + "</button>"
      + '<button type="button" class="btn" data-action="preview">' + (state.preview ? "編集に戻る" : "閲覧") + "</button>"
      + '<button type="button" class="btn edit-only" data-action="add-variant">差分を追加</button>'
      + '<button type="button" class="btn edit-only" data-action="duplicate">複製</button>'
      + '<button type="button" class="btn btn-danger edit-only" data-action="delete">削除</button>'
      + variantBar(monster)
      + "</div>"
      + variantEditor(monster)
      + '<div class="sheet-head">'
      + '<div class="portrait-wrap">'
      + '<button type="button" class="portrait" data-action="pick-image" aria-label="立ち絵を選ぶ">' + portrait + '<span class="portrait-hint edit-only">' + (url ? "画像を変更" : "画像を追加") + "</span></button>"
      + (url ? '<button type="button" class="text-btn edit-only" data-action="clear-image">画像を外す</button>' : "")
      + '<p class="hint edit-only">' + (url ? "この画像も ZIP に入ります" : "PNG / JPG / WEBP / GIF") + "</p>"
      + "</div>"
      + '<div class="head-copy">'
      + '<input class="name-hero" data-bind="name" value="' + h(monster.name) + '" placeholder="モンスター名" aria-label="モンスター名" ' + lockAttr() + ">"
      + '<p class="badges" id="badges">' + h(badgeText(view)) + "</p>"
      + '<p class="hint">' + hint + "</p>"
      + "</div></div>"
      + sections
      + '<div class="add-section edit-only">'
      + '<select id="new-section-kind" aria-label="追加するセクションの種類">'
      + '<option value="fields">項目（名前と値）</option>'
      + '<option value="notes">能力の説明</option>'
      + '<option value="loot">戦利品</option>'
      + '<option value="resource">数値リソース</option>'
      + '<option value="text">長文</option>'
      + "</select>"
      + '<button type="button" class="btn" data-action="add-section">セクションを追加</button>'
      + "</div>"
      + artsSection(monster)
      + magicSection(monster)
      + '<details class="piece">'
      + "<summary>駒の設定 <span>チャットパレットは" + (view.chatCustom == null ? "自動" : "手入力") + "</span></summary>"
      + '<div class="piece-grid">'
      + fieldInput("コマの大きさ（マス）", "size", monster.size, "decimal")
      + fieldInput("高度", "altitude", monster.altitude, "decimal")
      + fieldInput("駒の先制値", "initiative", monster.initiative, "decimal")
      + fieldInput("先制値の計算式", "initiativeFormula", monster.initiativeFormula, "text")
      + '<p class="hint wide">駒の先制値は盤面用です。能力や基本情報の先制値とは別に保存されます。</p>'
      + '<label class="checkline wide"><input type="checkbox" data-bind="secretDetails" ' + checkedAttr(monster.secretDetails) + " " + disAttr() + ">詳細を非公開にする</label>"
      + fieldInput("立ち絵位置 POS 現在", "posCurrent", monster.posCurrent, "decimal")
      + fieldInput("立ち絵位置 POS 最大", "posMax", monster.posMax, "decimal")
      + fieldInput("コマ画像 ICON 現在", "iconCurrent", monster.iconCurrent, "decimal")
      + fieldInput("コマ画像 ICON 最大", "iconMax", monster.iconMax, "decimal")
      + '<p class="hint wide">POS の最大は立ち絵の枚数、ICON の最大はコマ画像の枚数に合わせます。</p>'
      + '<label class="checkline wide"><input type="checkbox" data-bind="chat-manual" ' + checkedAttr(view.chatCustom != null) + " " + disAttr() + ">チャットパレットを手入力する</label>"
      + '<textarea class="wide" id="chat-text" data-bind="chat-text" rows="8" aria-label="チャットパレット" ' + chatLock + ">" + h(chat) + "</textarea>"
      + '<p class="hint wide">自動のときは、命中・打撃・回避・抵抗の次に練技、魔法、その下に戦利品が入ります。</p>'
      + fieldInput("バフ欄の名前", "buffName", monster.buffName, "text")
      + fieldInput("バフ欄の値", "buffValue", monster.buffValue, "text")
      + '<label class="wide">バフパレット<textarea data-bind="buffPalette" rows="5" aria-label="バフパレット" ' + lockAttr() + ">" + h(buffText) + "</textarea></label>"
      + '<p class="hint wide">「//ここから練技」「//ここから魔法」より下は、チェックした練技と呪文から作り直します。</p>'
      + "</div></details>"
      + "</article>";
    tuneTabOrder();
  }

  function tuneTabOrder() {
    const sheet = document.getElementById("sheet");
    if (!sheet) return;
    sheet.querySelectorAll("button, input[type='checkbox'], select, summary").forEach(function (el) {
      el.tabIndex = -1;
    });
  }

  function isTextField(el) {
    if (!el || el.disabled) return false;
    const tag = el.tagName;
    if (tag === "TEXTAREA") return isShown(el);
    if (tag !== "INPUT") return false;
    const type = (el.type || "text").toLowerCase();
    if (type === "checkbox" || type === "button" || type === "file" || type === "hidden" || type === "radio") return false;
    return isShown(el);
  }

  function isShown(el) {
    if (el.closest("[hidden]")) return false;
    let node = el;
    while (node && node !== document.body) {
      if (node.tagName === "DETAILS" && !node.open) return false;
      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      node = node.parentElement;
    }
    return true;
  }

  function textFields() {
    const sheet = document.getElementById("sheet");
    if (!sheet) return [];
    return Array.prototype.filter.call(sheet.querySelectorAll("input, textarea"), isTextField);
  }

  function onSheetTab(e) {
    if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const sheet = document.getElementById("sheet");
    if (!sheet || !e.target || !sheet.contains(e.target)) return;
    const fields = textFields();
    if (!fields.length) return;
    const next = tabNeighbor(e.target, fields, e.shiftKey);
    if (next < 0 || next >= fields.length) return;
    e.preventDefault();
    fields[next].focus();
  }

  function tabNeighbor(target, fields, backward) {
    const direct = fields.indexOf(target);
    if (direct >= 0) return direct + (backward ? -1 : 1);
    if (backward) {
      for (let i = fields.length - 1; i >= 0; i--) {
        if (target.compareDocumentPosition(fields[i]) & Node.DOCUMENT_POSITION_PRECEDING) return i;
      }
      return -1;
    }
    for (let i = 0; i < fields.length; i++) {
      if (target.compareDocumentPosition(fields[i]) & Node.DOCUMENT_POSITION_FOLLOWING) return i;
    }
    return fields.length;
  }

  function activeVariant(monster) {
    if (!monster || !state.variantId) return null;
    return (monster.variants || []).find(function (variant) { return variant.id === state.variantId; }) || null;
  }

  function ensureVariant() {
    const monster = current();
    if (!monster || !state.variantId) return;
    if (!(monster.variants || []).some(function (variant) { return variant.id === state.variantId; })) state.variantId = null;
  }

  function project(monster, variant) {
    if (!monster || !variant) return monster;
    const sections = monster.sections.map(function (group) {
      return {
        id: group.id,
        name: group.name,
        kind: group.kind,
        items: group.items.map(function (item) {
          const over = variant.items && variant.items[item.id];
          if (!over) return item;
          return Object.assign({}, item, over);
        })
      };
    });
    const copy = Object.assign({}, monster, { sections: sections });
    if (Object.prototype.hasOwnProperty.call(variant, "chatCustom")) copy.chatCustom = variant.chatCustom;
    return copy;
  }

  function viewing(monster) {
    const source = monster || current();
    return project(source, activeVariant(source));
  }

  function shown(monster, item, prop) {
    const variant = activeVariant(monster);
    const over = variant && variant.items && variant.items[item.id];
    if (over && Object.prototype.hasOwnProperty.call(over, prop)) return over[prop];
    return item[prop];
  }

  function writeShown(monster, item, prop, value) {
    const variant = activeVariant(monster);
    if (!variant || (prop !== "value" && prop !== "current")) {
      item[prop] = value;
      return;
    }
    if (!variant.items) variant.items = {};
    const same = String(value) === String(item[prop] == null ? "" : item[prop]);
    if (same) {
      const over = variant.items[item.id];
      if (over) {
        delete over[prop];
        if (!Object.prototype.hasOwnProperty.call(over, "value") && !Object.prototype.hasOwnProperty.call(over, "current")) {
          delete variant.items[item.id];
        }
      }
      return;
    }
    if (!variant.items[item.id]) variant.items[item.id] = {};
    variant.items[item.id][prop] = String(value);
  }

  function itemIsDiff(monster, itemId) {
    const variant = activeVariant(monster);
    const item = findItem(monster, itemId);
    const over = variant && variant.items && variant.items[itemId];
    if (!item || !over) return false;
    if (Object.prototype.hasOwnProperty.call(over, "value") && String(over.value) !== String(item.value)) return true;
    if (Object.prototype.hasOwnProperty.call(over, "current") && String(over.current) !== String(item.current)) return true;
    return false;
  }

  function diffMap(monster, variant) {
    const map = {};
    if (!variant || !variant.items) return map;
    const previous = state.variantId;
    state.variantId = variant.id;
    Object.keys(variant.items).forEach(function (id) {
      if (itemIsDiff(monster, id)) map[id] = true;
    });
    state.variantId = previous;
    return map;
  }

  function diffClass(item) {
    return item && sheetDiffs[item.id] ? " is-diff" : "";
  }

  function diffTitle(item, prop) {
    if (!item || !sheetDiffs[item.id]) return "";
    const monster = current();
    const variant = activeVariant(monster);
    const over = variant && variant.items && variant.items[item.id];
    if (!over || !Object.prototype.hasOwnProperty.call(over, prop)) return "";
    const base = findItem(monster, item.id);
    if (!base) return "";
    const original = String(base[prop] == null ? "" : base[prop]).trim();
    return ' title="本体は ' + h(original || "空") + '"';
  }

  function diffSummary(monster, variant) {
    const bits = [];
    const items = variant.items || {};
    monster.sections.forEach(function (group) {
      group.items.forEach(function (item) {
        const over = items[item.id];
        if (!over) return;
        const label = item.name || group.name || "本文";
        if (Object.prototype.hasOwnProperty.call(over, "value") && String(over.value) !== String(item.value)) {
          bits.push(label + " " + over.value);
        } else if (Object.prototype.hasOwnProperty.call(over, "current") && String(over.current) !== String(item.current)) {
          bits.push(label + " 現在" + over.current);
        }
      });
    });
    if (!bits.length) return "本体と同じ";
    const text = bits.join("、");
    return text.length > 42 ? text.slice(0, 42) + "…" : text;
  }

  function variantBar(monster) {
    const variants = monster.variants || [];
    if (!variants.length) return "";
    const currentVariant = activeVariant(monster);
    const chips = '<button type="button" class="chip' + (currentVariant ? "" : " is-on") + '" data-action="show-base">本体</button>'
      + variants.map(function (variant) {
        const on = currentVariant && currentVariant.id === variant.id;
        return '<button type="button" class="chip' + (on ? " is-on" : "") + '" data-action="show-variant" data-variant="' + h(variant.id) + '">' + h(variant.label || "差分") + "</button>";
      }).join("");
    return '<div class="variant-bar">' + chips + "</div>";
  }

  function variantEditor(monster) {
    const currentVariant = activeVariant(monster);
    if (!currentVariant) return "";
    return '<div class="variant-editor">'
      + '<label class="variant-label-line">差分の名前'
      + '<input class="variant-label" data-bind="variant-label" value="' + h(currentVariant.label) + '" placeholder="炎の欠片" aria-label="差分の名前" ' + lockAttr() + ">"
      + "</label>"
      + '<button type="button" class="text-btn edit-only" data-action="delete-variant">この差分を削除</button>'
      + "</div>";
  }

  function linkedNameOverride(monster, variant) {
    let found = null;
    monster.sections.forEach(function (group) {
      group.items.forEach(function (item) {
        if (found != null) return;
        if (!item.linked || item.name !== "名前") return;
        const over = variant.items && variant.items[item.id];
        if (over && Object.prototype.hasOwnProperty.call(over, "value")) found = over.value;
      });
    });
    return found;
  }

  function bake(monster, variant) {
    const view = project(monster, variant);
    const label = String(variant.label || "").trim() || "差分";
    const overridden = linkedNameOverride(monster, variant);
    const name = overridden != null ? overridden : (monster.name ? monster.name + "（" + label + "）" : label);
    view.name = name;
    view.sections.forEach(function (group) {
      group.items.forEach(function (item) {
        if (item.linked && item.name === "名前") item.value = name;
      });
    });
    return view;
  }

  function fieldInput(label, bind, value, mode) {
    const wide = bind === "buffValue" || bind === "initiativeFormula" ? " wide" : "";
    return '<label class="' + wide.trim() + '">' + label
      + '<input data-bind="' + bind + '" value="' + h(value) + '" ' + (mode === "decimal" ? 'inputmode="decimal"' : "") + " " + lockAttr() + ">"
      + "</label>";
  }

  function rerenderSheet(focusSelector) {
    const main = document.getElementById("main");
    const top = main.scrollTop;
    renderSheet();
    if (focusSelector) {
      const el = main.querySelector(focusSelector);
      if (el) {
        el.focus();
        if (el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
        return;
      }
    }
    main.scrollTop = top;
  }

  function syncNamed(monster, fieldName, value, source) {
    monster.sections.forEach(function (group) {
      group.items.forEach(function (item) {
        if (item === source || !item.linked || item.name !== fieldName) return;
        writeShown(monster, item, "value", value);
        const input = document.querySelector('[data-item="' + CSS.escape(item.id) + '"][data-prop="value"]');
        if (input && document.activeElement !== input) input.value = shown(monster, item, "value");
        markDiffRow(monster, item.id);
      });
    });
  }

  function applyAutoFixed(monster, source) {
    if (!source || String(source.name).endsWith("固定値")) return;
    const targetName = source.name + "固定値";
    monster.sections.forEach(function (group) {
      if (!group.items.includes(source)) return;
      const target = group.items.find(function (item) {
        return item !== source && item.name === targetName && item.autoFixed;
      });
      if (!target) return;
      const raw = String(shown(monster, source, "value")).trim();
      if (!/^-?\d+$/.test(raw)) return;
      writeShown(monster, target, "value", String(parseInt(raw, 10) + 7));
      const input = document.querySelector('[data-item="' + CSS.escape(target.id) + '"][data-prop="value"]');
      if (input && document.activeElement !== input) input.value = shown(monster, target, "value");
      markDiffRow(monster, target.id);
    });
  }

  function markDiffRow(monster, itemId) {
    const input = document.querySelector('[data-item="' + CSS.escape(itemId) + '"]');
    const host = input && input.closest(".item-row");
    if (!host) return;
    const on = itemIsDiff(monster, itemId);
    host.classList.toggle("is-diff", on);
    sheetDiffs[itemId] = on;
  }

  function touch(monster) {
    monster.updatedAt = Date.now();
    if (state.page === "template") {
      refreshChat(monster);
      refreshBuff(monster);
      scheduleTemplateSave();
      return;
    }
    refreshBadges(viewing(monster));
    refreshChat(monster);
    refreshBuff(monster);
    refreshListItem(monster);
    const variant = activeVariant(monster);
    if (variant) refreshVariantRow(monster, variant);
    scheduleSave(monster);
  }

  function refreshVariantRow(monster, variant) {
    const el = document.querySelector('.variant-item[data-variant="' + CSS.escape(variant.id) + '"] .mi-meta');
    if (el) el.textContent = diffSummary(monster, variant);
  }

  function onInput(e) {
    const t = e.target;
    if (!t.dataset) return;
    if (state.page === "magic") {
      onMagicInput(t);
      return;
    }
    if (state.page === "arts") {
      onArtInput(t);
      return;
    }
    const monster = current();
    if (!monster) return;
    const bind = t.dataset.bind || "";
    if (bind === "art-on") {
      const artId = t.dataset.art;
      if (!artId) return;
      if (!monster.arts) monster.arts = [];
      if (t.checked) {
        if (monster.arts.indexOf(artId) < 0) monster.arts.push(artId);
      } else {
        monster.arts = monster.arts.filter(function (id) { return id !== artId; });
      }
      const note = document.getElementById("art-note");
      if (note) note.textContent = artNote(monster);
      touch(monster);
      return;
    }
    if (bind === "magic-on" || bind === "magic-level" || bind === "magic-power") {
      const schoolId = t.dataset.school;
      if (!schoolId) return;
      if (!monster.magics) monster.magics = [];
      let pick = monster.magics.find(function (item) { return item.schoolId === schoolId; });
      if (!pick) {
        pick = { schoolId: schoolId, on: false, level: "", power: "" };
        monster.magics.push(pick);
      }
      if (bind === "magic-on") pick.on = t.checked;
      else if (bind === "magic-level") pick.level = t.value;
      else pick.power = t.value;
      const note = document.getElementById("magic-note");
      if (note) note.textContent = magicNote(monster);
      touch(monster);
      return;
    }
    if (bind === "variant-label") {
      const variant = activeVariant(monster);
      if (!variant) return;
      variant.label = t.value;
      const chip = document.querySelector('.chip[data-variant="' + CSS.escape(variant.id) + '"]');
      if (chip) chip.textContent = variant.label || "差分";
      const name = document.querySelector('.variant-item[data-variant="' + CSS.escape(variant.id) + '"] .mi-name');
      if (name) name.textContent = variant.label || "差分";
      document.title = (monster.name ? monster.name + "（" + (variant.label || "差分") + "）" : (variant.label || "差分")) + " - SW2.5 モンスター図鑑";
      touch(monster);
      return;
    }
    if (bind === "name") {
      monster.name = t.value;
      monster.sections.forEach(function (group) {
        group.items.forEach(function (item) {
          if (!item.linked || item.name !== "名前") return;
          item.value = t.value;
          const input = document.querySelector('[data-item="' + CSS.escape(item.id) + '"][data-prop="value"]');
          if (input && document.activeElement !== input && !itemIsDiff(monster, item.id)) input.value = t.value;
        });
      });
      touch(monster);
      return;
    }
    if (bind === "section-name") {
      const group = findSection(monster, t.dataset.section);
      if (group) group.name = t.value;
      touch(monster);
      return;
    }
    if (bind === "chat-manual") {
      if (t.checked) monster.chatCustom = MonsterXml.autoChat(monster);
      else monster.chatCustom = null;
      const area = document.getElementById("chat-text");
      if (area) {
        area.readOnly = monster.chatCustom == null;
        area.value = monster.chatCustom == null ? MonsterXml.autoChat(monster) : monster.chatCustom;
      }
      const note = document.querySelector(".piece summary span");
      if (note) note.textContent = "チャットパレットは" + (monster.chatCustom == null ? "自動" : "手入力");
      touch(monster);
      return;
    }
    if (bind === "chat-text") {
      const text = stripGeneratedChat(t.value);
      const variant = activeVariant(monster);
      if (variant && monster.chatCustom != null) {
        if (text === monster.chatCustom) delete variant.chatCustom;
        else variant.chatCustom = text;
      } else monster.chatCustom = text;
      touch(monster);
      return;
    }
    if (bind === "buffPalette") {
      monster.buffPalette = stripBuffGenerated(t.value);
      touch(monster);
      return;
    }
    if (["size", "altitude", "initiative", "initiativeFormula", "posCurrent", "posMax", "iconCurrent", "iconMax", "buffValue", "buffName", "secretDetails"].indexOf(bind) >= 0) {
      monster[bind] = t.type === "checkbox" ? t.checked : t.value;
      touch(monster);
      return;
    }
    if (!t.dataset.item) return;
    const item = findItem(monster, t.dataset.item);
    if (!item) return;
    const prop = t.dataset.prop;
    if (!prop) return;
    if (prop === "note") {
      item.xmlType = t.checked ? "note" : "";
      monster.updatedAt = Date.now();
      rerenderSheet('[data-item="' + CSS.escape(item.id) + '"][data-prop="value"]');
      queueSave(monster).catch(showError);
      return;
    }
    if (t.type === "checkbox") item[prop] = t.checked;
    else if (prop === "value" || prop === "current") writeShown(monster, item, prop, t.value);
    else item[prop] = t.value;

    if (prop === "name") {
      const fixed = t.closest(".kv, .res, .loot, .action, .text-item");
      const box = fixed && fixed.querySelector(".auto-fixed");
      if (box) box.hidden = !item.name.endsWith("固定値");
      const valueInput = fixed && fixed.querySelector('[data-prop="value"]');
      if (valueInput && valueInput.tagName === "INPUT") {
        const list = datalistFor(item.name);
        if (list) valueInput.setAttribute("list", list);
        else valueInput.removeAttribute("list");
        if (!valueInput.value) valueInput.placeholder = placeholderFor(item.name);
      }
    }

    if (prop === "autoFixed" && item.autoFixed) {
      const group = monster.sections.find(function (section) { return section.items.includes(item); });
      const baseName = item.name.slice(0, -3);
      const base = group && group.items.find(function (other) { return other.name === baseName; });
      if (base) applyAutoFixed(monster, base);
    }

    if (prop === "value") {
      if (!activeVariant(monster) && item.autoFixed && item.name.endsWith("固定値")) {
        item.autoFixed = false;
        const box = document.querySelector('[data-item="' + CSS.escape(item.id) + '"][data-prop="autoFixed"]');
        if (box) box.checked = false;
      }
      if (item.xmlType === "numberResource" && item.currentFollows) {
        writeShown(monster, item, "current", shown(monster, item, "value"));
        const cur = document.querySelector('[data-item="' + CSS.escape(item.id) + '"][data-prop="current"]');
        if (cur && document.activeElement !== cur) cur.value = shown(monster, item, "current");
      }
      if (item.linked) {
        syncNamed(monster, item.name, shown(monster, item, "value"), item);
        if (item.name === "名前" && !activeVariant(monster)) {
          monster.name = item.value;
          const hero = document.querySelector('[data-bind="name"]');
          if (hero && document.activeElement !== hero) hero.value = item.value;
        }
      }
      applyAutoFixed(monster, item);
      markDiffRow(monster, item.id);
    }

    if (prop === "current") {
      if (!activeVariant(monster)) item.currentFollows = item.current === item.value;
      markDiffRow(monster, item.id);
    }
    touch(monster);
  }

  function queueRenderList() {
    clearTimeout(listTimer);
    listTimer = setTimeout(renderList, 0);
  }

  function onFocusOut(e) {
    const t = e.target;
    const monster = current();
    if (!monster || !(t instanceof HTMLElement)) return;
    let relevant = t.dataset.bind === "name";
    if (t.dataset.item && (t.dataset.prop === "value" || t.dataset.prop === "name")) {
      const item = findItem(monster, t.dataset.item);
      if (t.dataset.prop === "name") relevant = true;
      if (item && ["名前", "レベル", "モンスター区別", "生息地", "参照"].indexOf(item.name) >= 0) relevant = true;
    }
    if (relevant) queueRenderList();
  }

  function newItemFor(group) {
    if (group.kind === "resource") return MonsterXml.makeItem("新規", "", { xmlType: "numberResource", current: "", currentFollows: true });
    if (group.kind === "notes" || group.kind === "text") return MonsterXml.makeItem("", "", { xmlType: "note" });
    return MonsterXml.makeItem("", "");
  }

  function move(list, index, dir) {
    const next = index + dir;
    if (index < 0 || next < 0 || next >= list.length) return false;
    const item = list.splice(index, 1)[0];
    list.splice(next, 0, item);
    return true;
  }

  function openCatalog(page) {
    state.page = state.page === page ? "bestiary" : page;
    state.preview = false;
    if (state.page === "magic" && !currentSchool()) state.schoolId = (state.magic.schools[0] || {}).id || null;
    renderList();
    if (state.page === "magic") renderMagic();
    else if (state.page === "arts") renderArts();
    else renderSheet();
    document.getElementById("main").scrollTop = 0;
  }

  function toggleTemplate() {
    openCatalog("template");
  }

  function defaultTemplate() {
    const monster = MonsterXml.blank();
    monster.id = "form-template";
    monster.image = null;
    monster.variants = [];
    monster.arts = [];
    monster.magics = [];
    return monster;
  }

  function normalizeTemplate(raw) {
    const source = raw && typeof raw === "object" ? JSON.parse(JSON.stringify(raw)) : null;
    const monster = MonsterXml.normalize(source || defaultTemplate());
    monster.id = "form-template";
    monster.image = null;
    monster.variants = [];
    monster.arts = [];
    monster.magics = [];
    if (!monster.sections.length) return defaultTemplate();
    return monster;
  }

  function cloneFromTemplate() {
    const source = state.template || defaultTemplate();
    const plain = JSON.parse(JSON.stringify(Object.assign({}, source, { image: null })));
    const monster = MonsterXml.normalize(plain);
    monster.id = MonsterXml.uid();
    monster.image = null;
    monster.name = "";
    monster.createdAt = Date.now();
    monster.updatedAt = monster.createdAt;
    monster.variants = [];
    monster.arts = [];
    monster.magics = [];
    monster.sections.forEach(function (group) {
      group.id = MonsterXml.uid();
      group.items.forEach(function (item) {
        item.id = MonsterXml.uid();
        if (item.linked && item.name === "名前") item.value = "";
      });
    });
    return monster;
  }

  function renderTemplate() {
    const main = document.getElementById("main");
    const monster = state.template || defaultTemplate();
    state.template = monster;
    main.classList.remove("is-preview");
    document.title = "初期形式 - SW2.5 モンスター図鑑";
    const sections = monster.sections.map(function (group, index) {
      return renderSection(group, index, monster.sections.length);
    }).join("");
    const chat = paletteChat(monster);
    const buffText = paletteBuff(monster);
    const chatLock = monster.chatCustom == null ? "readonly" : "";
    main.innerHTML = '<article class="sheet" id="sheet">'
      + '<div class="sheet-actions">'
      + '<button type="button" class="btn btn-primary" data-action="create">この形式でモンスターを追加</button>'
      + '<button type="button" class="btn" data-action="reset-template">初期形式に戻す</button>'
      + "</div>"
      + '<h2 class="sec-label">入力欄の初期形式</h2>'
      + '<p class="hint">ここで決めた欄と初期値が、新しいモンスターを追加したときに入ります。すでに登録したモンスターは変わりません。この設定も、このブラウザにだけ残ります。</p>'
      + sections
      + '<div class="add-section edit-only">'
      + '<select id="new-section-kind" aria-label="追加するセクションの種類">'
      + '<option value="fields">項目（名前と値）</option>'
      + '<option value="notes">能力の説明</option>'
      + '<option value="loot">戦利品</option>'
      + '<option value="resource">数値リソース</option>'
      + '<option value="text">長文</option>'
      + "</select>"
      + '<button type="button" class="btn" data-action="add-section">セクションを追加</button>'
      + "</div>"
      + '<details class="piece" open>'
      + "<summary>駒の初期設定 <span>チャットパレットは" + (monster.chatCustom == null ? "自動" : "手入力") + "</span></summary>"
      + '<div class="piece-grid">'
      + fieldInput("コマの大きさ（マス）", "size", monster.size, "decimal")
      + fieldInput("高度", "altitude", monster.altitude, "decimal")
      + fieldInput("駒の先制値", "initiative", monster.initiative, "decimal")
      + fieldInput("先制値の計算式", "initiativeFormula", monster.initiativeFormula, "text")
      + '<label class="checkline wide"><input type="checkbox" data-bind="secretDetails" ' + checkedAttr(monster.secretDetails) + ">詳細を非公開にする</label>"
      + fieldInput("立ち絵位置 POS 現在", "posCurrent", monster.posCurrent, "decimal")
      + fieldInput("立ち絵位置 POS 最大", "posMax", monster.posMax, "decimal")
      + fieldInput("コマ画像 ICON 現在", "iconCurrent", monster.iconCurrent, "decimal")
      + fieldInput("コマ画像 ICON 最大", "iconMax", monster.iconMax, "decimal")
      + '<label class="checkline wide"><input type="checkbox" data-bind="chat-manual" ' + checkedAttr(monster.chatCustom != null) + ">チャットパレットを手入力する</label>"
      + '<textarea class="wide" id="chat-text" data-bind="chat-text" rows="8" aria-label="チャットパレット" ' + chatLock + ">" + h(chat) + "</textarea>"
      + fieldInput("バフ欄の名前", "buffName", monster.buffName, "text")
      + fieldInput("バフ欄の値", "buffValue", monster.buffValue, "text")
      + '<label class="wide">バフパレット<textarea data-bind="buffPalette" rows="5" aria-label="バフパレット">' + h(buffText) + "</textarea></label>"
      + "</div></details>"
      + "</article>";
    tuneTabOrder();
  }

  function scheduleTemplateSave() {
    setStatus("保存しています…");
    clearTimeout(templateTimer);
    templateTimer = setTimeout(function () {
      saveTemplate().catch(function (err) {
        console.error(err);
        setStatus("保存に失敗");
        toast("初期形式の保存に失敗しました");
      });
    }, 280);
  }

  async function saveTemplate() {
    if (!state.template) return;
    const plain = JSON.parse(JSON.stringify(Object.assign({}, state.template, { image: null })));
    await dbSetMeta("template", plain);
    setStatus("このブラウザに保存済み");
  }

  async function resetTemplate() {
    if (!confirm("入力欄の初期形式を、最初の形に戻しますか？")) return;
    state.template = defaultTemplate();
    await saveTemplate();
    renderTemplate();
    toast("初期形式を最初の形に戻しました");
  }

  function toggleMagic() {
    openCatalog("magic");
  }

  function toggleArts() {
    openCatalog("arts");
  }

  function visibleArts() {
    const q = state.query.trim().toLowerCase();
    if (!q) return state.arts.items.slice();
    return state.arts.items.filter(function (item) {
      return [item.level, item.name, item.effect, item.rounds].join("\n").toLowerCase().indexOf(q) >= 0;
    });
  }

  function renderArtsList() {
    const scroller = document.getElementById("list");
    const top = scroller.scrollTop;
    const rows = visibleArts();
    const count = document.getElementById("count");
    count.textContent = rows.length === state.arts.items.length
      ? state.arts.items.length + " 練技"
      : rows.length + " / " + state.arts.items.length + " 練技";
    const box = document.getElementById("list-items");
    if (!rows.length) {
      box.innerHTML = '<p class="empty-list">' + (state.arts.items.length ? "該当する練技はありません。" : "まだ練技がありません。") + "</p>";
    } else {
      box.innerHTML = rows.map(function (item) {
        const level = firstInt(item.level);
        return '<button type="button" class="monster-item" data-art="' + h(item.id) + '">'
          + '<span class="thumb"><span>練</span></span>'
          + '<span class="mi-text"><span class="mi-name">' + h(item.name || "（無名の練技）") + '</span><span class="mi-meta">' + h(level == null ? "レベルなし" : "Lv" + level) + "</span></span>"
          + "</button>";
      }).join("");
    }
    scroller.scrollTop = top;
  }

  function renderArts() {
    const main = document.getElementById("main");
    main.classList.remove("is-preview");
    document.title = "練技 - SW2.5 モンスター図鑑";
    const items = state.arts.items;
    const rows = items.map(function (item, index) {
      const last = index === items.length - 1;
      return '<div class="art-row">'
        + '<input class="num" data-bind="art-level" data-art="' + h(item.id) + '" value="' + h(item.level) + '" inputmode="numeric" placeholder="1" aria-label="練技レベル">'
        + '<input data-bind="art-name" data-art="' + h(item.id) + '" value="' + h(item.name) + '" placeholder="マッスルベアー" aria-label="練技名">'
        + '<input class="art-effect" data-bind="art-effect" data-art="' + h(item.id) + '" value="' + h(item.effect) + '" placeholder="DB+2" aria-label="効果">'
        + '<input class="num art-rounds" data-bind="art-rounds" data-art="' + h(item.id) + '" value="' + h(item.rounds) + '" inputmode="numeric" placeholder="3" aria-label="ラウンド">'
        + '<div class="row-tools">'
        + '<button type="button" class="icon-btn" data-action="up-art" data-art="' + h(item.id) + '" title="上へ" ' + (index === 0 ? "disabled" : "") + ">↑</button>"
        + '<button type="button" class="icon-btn" data-action="down-art" data-art="' + h(item.id) + '" title="下へ" ' + (last ? "disabled" : "") + ">↓</button>"
        + '<button type="button" class="icon-btn" data-action="del-art" data-art="' + h(item.id) + '" title="削除">×</button>'
        + "</div></div>";
    }).join("");
    main.innerHTML = '<article class="sheet" id="sheet">'
      + '<div class="sheet-actions">'
      + '<button type="button" class="btn btn-primary" data-action="add-art">練技を追加</button>'
      + '<button type="button" class="btn" data-action="export-arts">練技JSONを書き出す</button>'
      + "</div>"
      + '<h2 class="sec-label">練技</h2>'
      + '<p class="hint">名前と効果、ラウンドを書きます。チェックした練技は、チャットパレットへ &名前/効果/3、バフパレットへ 名前 効果 3 と入ります。ラウンドが空なら 3 です。書き出した JSON は、ほかの人の図鑑へ読み込めます。</p>'
      + '<div class="art-head"><span>Lv</span><span>名前</span><span>効果</span><span>R</span></div>'
      + (rows || '<p class="empty-sec">まだ練技がありません。</p>')
      + "</article>";
    tuneTabOrder();
  }

  function scheduleArtsSave() {
    clearTimeout(artsTimer);
    artsTimer = setTimeout(function () {
      dbSetMeta("arts", state.arts).then(function () {
        setStatus("このブラウザに保存済み");
      }).catch(function (err) {
        console.error(err);
        setStatus("保存に失敗");
        toast("練技データの保存に失敗しました");
      });
    }, 280);
  }

  function refreshArtRow(item) {
    const el = document.querySelector('.monster-item[data-art="' + CSS.escape(item.id) + '"]');
    if (!el) return;
    const level = firstInt(item.level);
    el.querySelector(".mi-name").textContent = item.name || "（無名の練技）";
    el.querySelector(".mi-meta").textContent = level == null ? "レベルなし" : "Lv" + level;
  }

  function onArtInput(t) {
    if (!t.dataset || !t.dataset.art) return;
    const item = state.arts.items.find(function (art) { return art.id === t.dataset.art; });
    if (!item) return;
    const bind = t.dataset.bind || "";
    if (bind === "art-level") item.level = t.value;
    else if (bind === "art-name") item.name = t.value;
    else if (bind === "art-effect") item.effect = t.value;
    else if (bind === "art-rounds") item.rounds = t.value;
    else return;
    refreshArtRow(item);
    setStatus("保存しています…");
    scheduleArtsSave();
  }

  function legacyArtParts(item) {
    const chat = String(item.chat || "").split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean)[0] || "";
    const chatMatch = chat.match(/^&([^/\n]+)\/([^/\n]*)\/([^/\s]+)\s*$/);
    if (chatMatch) return { effect: chatMatch[2], rounds: chatMatch[3] };
    const parts = String(item.buff || "").trim().split(/[\s\u3000]+/);
    if (parts.length >= 3 && /^(?:\d+|永続)$/.test(parts[parts.length - 1])) {
      const rounds = parts.pop();
      parts.shift();
      return { effect: parts.join(" "), rounds: rounds };
    }
    return { effect: "", rounds: "" };
  }

  function normalizeArts(raw) {
    const source = Array.isArray(raw) ? { items: raw } : (raw && typeof raw === "object" ? raw : {});
    const items = Array.isArray(source.items) ? source.items : [];
    return {
      items: items.filter(function (item) {
        return item && typeof item === "object";
      }).map(function (item) {
        const legacy = legacyArtParts(item);
        const effect = item.effect != null && String(item.effect) !== "" ? String(item.effect) : legacy.effect;
        const rounds = item.rounds != null && String(item.rounds) !== "" ? String(item.rounds) : (legacy.rounds || "3");
        return {
          id: item.id || MonsterXml.uid(),
          level: item.level == null ? "" : String(item.level),
          name: item.name == null ? "" : String(item.name),
          effect: effect,
          rounds: rounds
        };
      })
    };
  }

  async function addSchool() {
    const school = { id: MonsterXml.uid(), name: "", spells: [] };
    state.magic.schools.push(school);
    state.page = "magic";
    state.schoolId = school.id;
    await dbSetMeta("magic", state.magic);
    renderList();
    renderMagic();
    const input = document.querySelector('[data-bind="school-name"]');
    if (input) input.focus();
    toast("系統を追加しました");
  }

  async function addSpell() {
    const school = currentSchool();
    if (!school) return;
    const spell = { id: MonsterXml.uid(), level: "", name: "", chat: "", chatPower: false, buff: "" };
    school.spells.push(spell);
    await dbSetMeta("magic", state.magic);
    renderMagicList();
    renderMagic();
    const input = document.querySelector('[data-spell="' + CSS.escape(spell.id) + '"]');
    if (input) input.focus();
  }

  async function deleteSchool() {
    const school = currentSchool();
    if (!school) return;
    const label = school.name || "無名の系統";
    if (!confirm("系統「" + label + "」と、その呪文を削除しますか？")) return;
    state.magic.schools = state.magic.schools.filter(function (item) { return item !== school; });
    const touched = [];
    state.monsters.forEach(function (monster) {
      const next = (monster.magics || []).filter(function (pick) { return pick.schoolId !== school.id; });
      if (next.length !== (monster.magics || []).length) {
        monster.magics = next;
        touched.push(monster);
      }
    });
    state.schoolId = (state.magic.schools[0] || {}).id || null;
    await dbSetMeta("magic", state.magic);
    for (let i = 0; i < touched.length; i++) await queueSave(touched[i]);
    renderList();
    renderMagic();
    toast("系統を削除しました");
  }

  async function deleteSpell(spellId) {
    const school = currentSchool();
    if (!school) return;
    const spell = school.spells.find(function (item) { return item.id === spellId; });
    if (!spell) return;
    if ((spell.name || spell.chat || spell.buff) && !confirm("この呪文を削除しますか？")) return;
    school.spells = school.spells.filter(function (item) { return item !== spell; });
    await dbSetMeta("magic", state.magic);
    renderMagicList();
    renderMagic();
  }

  async function addArt() {
    const item = { id: MonsterXml.uid(), level: "", name: "", effect: "", rounds: "3" };
    state.arts.items.push(item);
    state.page = "arts";
    state.query = "";
    const search = document.getElementById("search");
    if (search) search.value = "";
    await dbSetMeta("arts", state.arts);
    renderList();
    renderArts();
    const input = document.querySelector('[data-art="' + CSS.escape(item.id) + '"]');
    if (input) input.focus();
  }

  async function deleteArt(artId) {
    const item = state.arts.items.find(function (art) { return art.id === artId; });
    if (!item) return;
    if ((item.name || item.effect) && !confirm("練技「" + (item.name || "無名") + "」を削除しますか？")) return;
    state.arts.items = state.arts.items.filter(function (art) { return art !== item; });
    const touched = [];
    state.monsters.forEach(function (monster) {
      const next = (monster.arts || []).filter(function (id) { return id !== item.id; });
      if (next.length !== (monster.arts || []).length) {
        monster.arts = next;
        touched.push(monster);
      }
    });
    await dbSetMeta("arts", state.arts);
    for (let i = 0; i < touched.length; i++) await queueSave(touched[i]);
    renderList();
    renderArts();
  }

  async function moveArt(artId, dir) {
    const index = state.arts.items.findIndex(function (item) { return item.id === artId; });
    if (!move(state.arts.items, index, dir)) return;
    await dbSetMeta("arts", state.arts);
    renderArts();
    const input = document.querySelector('[data-art="' + CSS.escape(artId) + '"]');
    if (input) input.focus();
  }

  async function moveSpell(spellId, dir) {
    const school = currentSchool();
    if (!school) return;
    const index = school.spells.findIndex(function (item) { return item.id === spellId; });
    if (!move(school.spells, index, dir)) return;
    await dbSetMeta("magic", state.magic);
    renderMagic();
    const input = document.querySelector('[data-spell="' + CSS.escape(spellId) + '"]');
    if (input) input.focus();
  }

  async function handleClick(e) {
    if (state.page === "magic") {
      const schoolRow = e.target.closest(".monster-item[data-school]");
      if (schoolRow && !e.target.closest("[data-action]")) {
        state.schoolId = schoolRow.dataset.school;
        renderMagicList();
        renderMagic();
        document.getElementById("main").scrollTop = 0;
        closeMenu();
        return;
      }
    }
    if (state.page === "arts") {
      const artRow = e.target.closest(".monster-item[data-art]");
      if (artRow && !e.target.closest("[data-action]")) {
        const input = document.querySelector('#sheet [data-art="' + CSS.escape(artRow.dataset.art) + '"]');
        if (input) {
          input.focus();
          input.scrollIntoView({ block: "center" });
        }
        closeMenu();
        return;
      }
    }
    const row = e.target.closest(".monster-item, .variant-item");
    if (row && !e.target.closest("[data-action]")) {
      const nextVariant = row.dataset.variant || null;
      if (state.page !== "bestiary" || row.dataset.id !== state.selectedId || nextVariant !== (state.variantId || null)) {
        state.page = "bestiary";
        state.selectedId = row.dataset.id;
        state.variantId = nextVariant;
        renderList();
        renderSheet();
        document.getElementById("main").scrollTop = 0;
      }
      closeMenu();
      return;
    }
    const btn = e.target.closest("[data-action]");
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action !== "symbol") closeMenu();
    if (busy && (action === "export" || action === "export-all" || action === "export-json" || action === "export-magic" || action === "export-arts" || action === "export-catalog" || action === "import")) {
      toast("処理中です");
      return;
    }

    if (action === "toggle-magic") return toggleMagic();
    if (action === "toggle-arts") return toggleArts();
    if (action === "toggle-template") return toggleTemplate();
    if (action === "reset-template") return resetTemplate();
    if (action === "add-art") return addArt();
    if (action === "del-art") return deleteArt(btn.dataset.art);
    if (action === "up-art" || action === "down-art") return moveArt(btn.dataset.art, action === "up-art" ? -1 : 1);
    if (action === "add-school") return addSchool();
    if (action === "add-spell") return addSpell();
    if (action === "del-school") return deleteSchool();
    if (action === "del-spell") return deleteSpell(btn.dataset.spell);
    if (action === "up-spell" || action === "down-spell") return moveSpell(btn.dataset.spell, action === "up-spell" ? -1 : 1);
    if (action === "create") return createMonster();
    if (action === "import") {
      document.getElementById("file-import").click();
      return;
    }
    if (action === "export-json") return exportBook();
    if (action === "export-magic") return exportCatalog("magic");
    if (action === "export-arts") return exportCatalog("arts");
    if (action === "export-catalog") return exportCatalog("both");
    if (action === "export-all") return exportAll();
    if (action === "clear-all") return clearAll();
    if (action === "preview") {
      state.preview = !state.preview;
      rerenderSheet();
      return;
    }
    if (action === "pick-image") {
      document.getElementById("file-image").click();
      return;
    }

    const monster = current();
    if (!monster) return;
    if (state.page === "template" && ["export", "duplicate", "delete", "add-variant", "delete-variant", "show-base", "show-variant", "pick-image", "clear-image"].indexOf(action) >= 0) return;

    if (action === "export") return exportOne(monster);
    if (action === "duplicate") return duplicateMonster(monster);
    if (action === "delete") return deleteMonster(monster);
    if (action === "add-variant") return addVariant(monster);
    if (action === "delete-variant") return deleteVariant(monster);
    if (action === "show-base") return showVariant(null);
    if (action === "show-variant") return showVariant(btn.dataset.variant);
    if (action === "clear-image") {
      clearUrl(monster.id);
      monster.image = null;
      await queueSave(monster);
      rerenderSheet();
      renderList();
      return;
    }
    if (action === "add-section") return addSection(monster);
    if (action === "add-item") return addItem(monster, btn.dataset.section);
    if (action === "del-item") return deleteItem(monster, btn.dataset.section, btn.dataset.item);
    if (action === "up-item" || action === "down-item") return moveItem(monster, btn.dataset.section, btn.dataset.item, action === "up-item" ? -1 : 1);
    if (action === "up-section" || action === "down-section") return moveSection(monster, btn.dataset.section, action === "up-section" ? -1 : 1);
    if (action === "del-section") return deleteSection(monster, btn.dataset.section);
    if (action === "add-attack") return addAttack(monster, btn.dataset.section);
    if (action === "fill-loot") return fillLoot(monster, btn.dataset.section);
    if (action === "sync-skills") return syncSkills(monster, btn.dataset.section);
    if (action === "symbol") return applySymbol(monster, btn.dataset.item, btn.dataset.symbol);
  }

  function markSelected() {
    document.querySelectorAll(".monster-item, .variant-item").forEach(function (el) {
      const on = el.dataset.id === state.selectedId && (el.dataset.variant || null) === (state.variantId || null);
      el.classList.toggle("is-selected", on);
      el.setAttribute("aria-current", on ? "true" : "false");
    });
  }

  function closeMenu() {
    document.querySelectorAll("details.menu").forEach(function (menu) { menu.open = false; });
  }

  async function createMonster() {
    const monster = cloneFromTemplate();
    state.page = "bestiary";
    state.monsters.push(monster);
    state.selectedId = monster.id;
    state.variantId = null;
    state.preview = false;
    await queueSave(monster);
    renderList();
    renderSheet();
    const input = document.querySelector('[data-bind="name"]');
    if (input) input.focus();
    const row = document.querySelector('.monster-item[data-id="' + CSS.escape(monster.id) + '"]');
    if (row && row.scrollIntoView) row.scrollIntoView({ block: "nearest" });
    toast("新しいモンスターを追加しました");
  }

  async function duplicateMonster(monster) {
    const copy = cloneMonster(monster);
    state.monsters.push(copy);
    state.selectedId = copy.id;
    state.variantId = null;
    await queueSave(copy);
    renderList();
    renderSheet();
    toast("複製しました");
  }

  function cloneMonster(monster) {
    const plain = JSON.parse(JSON.stringify(Object.assign({}, monster, { image: null })));
    const copy = MonsterXml.normalize(plain);
    copy.id = MonsterXml.uid();
    copy.image = monster.image ? {
      hash: monster.image.hash,
      mime: monster.image.mime,
      ext: monster.image.ext,
      blob: monster.image.blob
    } : null;
    copy.name = monster.name ? monster.name + "（コピー）" : "";
    copy.createdAt = Date.now();
    copy.updatedAt = copy.createdAt;
    const idMap = {};
    copy.sections.forEach(function (group) {
      group.id = MonsterXml.uid();
      group.items.forEach(function (item) {
        const nextId = MonsterXml.uid();
        idMap[item.id] = nextId;
        item.id = nextId;
        if (item.linked && item.name === "名前") item.value = copy.name;
      });
    });
    copy.variants.forEach(function (variant) {
      const items = {};
      Object.keys(variant.items || {}).forEach(function (oldId) {
        if (idMap[oldId]) items[idMap[oldId]] = variant.items[oldId];
      });
      variant.id = MonsterXml.uid();
      variant.items = items;
    });
    return copy;
  }

  async function addVariant(monster) {
    if (!monster.variants) monster.variants = [];
    const variant = {
      id: MonsterXml.uid(),
      label: "差分" + (monster.variants.length + 1),
      items: {}
    };
    monster.variants.push(variant);
    state.variantId = variant.id;
    state.preview = false;
    await queueSave(monster);
    renderList();
    renderSheet();
    const input = document.querySelector("[data-bind='variant-label']");
    if (input) {
      input.focus();
      input.select();
    }
    toast("差分を追加しました。違う値だけを書き換えてください");
  }

  function showVariant(id) {
    const monster = current();
    if (!monster) return;
    if ((state.variantId || null) === (id || null)) return;
    state.variantId = id || null;
    ensureVariant();
    markSelected();
    renderSheet();
    document.getElementById("main").scrollTop = 0;
  }

  async function deleteVariant(monster) {
    const variant = activeVariant(monster);
    if (!variant) return;
    const label = variant.label || "差分";
    if (!confirm("差分「" + label + "」を削除しますか？本体はそのまま残ります。")) return;
    monster.variants = (monster.variants || []).filter(function (entry) { return entry !== variant; });
    state.variantId = null;
    await queueSave(monster);
    renderList();
    renderSheet();
    toast("差分を削除しました");
  }

  async function deleteMonster(monster) {
    const label = monster.name || "名前なし";
    const extra = monster.variants && monster.variants.length ? "差分" + monster.variants.length + "件も一緒に消えます。" : "";
    if (!confirm("「" + label + "」を図鑑から削除しますか？" + extra)) return;
    state.monsters = state.monsters.filter(function (entry) { return entry.id !== monster.id; });
    clearUrl(monster.id);
    if (state.selectedId === monster.id) {
      state.selectedId = null;
      state.variantId = null;
    }
    await dbDelete(monster.id);
    ensureSelection();
    renderList();
    renderSheet();
    toast("削除しました");
  }

  async function clearAll() {
    if (!state.monsters.length) {
      toast("図鑑は空です");
      return;
    }
    if (!confirm("図鑑のモンスターをすべて削除します。元に戻せません。")) return;
    const ids = state.monsters.map(function (monster) { return monster.id; });
    state.monsters = [];
    state.selectedId = null;
    state.variantId = null;
    ids.forEach(clearUrl);
    await dbClear();
    await dbSetMeta("initialized", true);
    renderList();
    renderSheet();
    toast("図鑑を空にしました");
  }

  async function addSection(monster) {
    const kind = document.getElementById("new-section-kind").value;
    const names = {
      fields: "追加項目",
      notes: "追加能力",
      loot: "追加の戦利品",
      resource: "追加リソース",
      text: "追加の文章"
    };
    const group = {
      id: MonsterXml.uid(),
      name: names[kind] || "追加",
      kind: kind,
      items: []
    };
    group.items.push(newItemFor(group));
    monster.sections.push(group);
    await queueSave(monster);
    rerenderSheet('[data-section="' + CSS.escape(group.id) + '"]');
  }

  async function addItem(monster, sectionId) {
    const group = findSection(monster, sectionId);
    if (!group) return;
    const item = newItemFor(group);
    group.items.push(item);
    await queueSave(monster);
    rerenderSheet('[data-item="' + CSS.escape(item.id) + '"][data-prop="name"]');
  }

  async function deleteItem(monster, sectionId, itemId) {
    const group = findSection(monster, sectionId);
    if (!group) return;
    const item = group.items.find(function (entry) { return entry.id === itemId; });
    if (!item) return;
    if (String(item.value).trim() && !confirm("この項目を削除しますか？")) return;
    group.items = group.items.filter(function (entry) { return entry !== item; });
    (monster.variants || []).forEach(function (variant) {
      if (variant.items) delete variant.items[itemId];
    });
    await queueSave(monster);
    rerenderSheet();
    refreshBadges(monster);
    refreshChat(monster);
  }

  async function moveItem(monster, sectionId, itemId, dir) {
    const group = findSection(monster, sectionId);
    if (!group) return;
    const index = group.items.findIndex(function (entry) { return entry.id === itemId; });
    if (!move(group.items, index, dir)) return;
    await queueSave(monster);
    rerenderSheet('[data-item="' + CSS.escape(itemId) + '"][data-prop="name"]');
  }

  async function moveSection(monster, sectionId, dir) {
    const index = monster.sections.findIndex(function (group) { return group.id === sectionId; });
    if (!move(monster.sections, index, dir)) return;
    await queueSave(monster);
    rerenderSheet('[data-bind="section-name"][data-section="' + CSS.escape(sectionId) + '"]');
  }

  async function deleteSection(monster, sectionId) {
    const group = findSection(monster, sectionId);
    if (!group) return;
    if (!confirm("セクション「" + (group.name || "無名") + "」を削除しますか？")) return;
    monster.sections = monster.sections.filter(function (entry) { return entry !== group; });
    const gone = {};
    group.items.forEach(function (item) { gone[item.id] = true; });
    (monster.variants || []).forEach(function (variant) {
      Object.keys(variant.items || {}).forEach(function (id) {
        if (gone[id]) delete variant.items[id];
      });
    });
    await queueSave(monster);
    rerenderSheet();
    refreshChat(monster);
  }

  async function addAttack(monster, sectionId) {
    const group = findSection(monster, sectionId);
    if (!group) return;
    const names = new Set(group.items.map(function (item) { return item.name; }));
    let created;
    if (!names.has("攻撃方法") && !names.has("打撃点")) {
      created = [MonsterXml.makeItem("攻撃方法", ""), MonsterXml.makeItem("打撃点", "")];
      group.items.push(created[0], created[1]);
    } else {
      let n = 2;
      while (names.has("攻撃方法" + n) || names.has("打撃点" + n)) n += 1;
      created = [MonsterXml.makeItem("攻撃方法" + n, ""), MonsterXml.makeItem("打撃点" + n, "")];
      let index = -1;
      group.items.forEach(function (item, i) {
        if (item.name.startsWith("打撃点") || item.name.startsWith("攻撃方法")) index = i;
      });
      group.items.splice(index + 1, 0, created[0], created[1]);
    }
    await queueSave(monster);
    rerenderSheet('[data-item="' + CSS.escape(created[0].id) + '"][data-prop="value"]');
    refreshChat(monster);
  }

  async function fillLoot(monster, sectionId) {
    const group = findSection(monster, sectionId);
    if (!group) return;
    ["2~3", "4~8", "9~10", "11~"].forEach(function (range) {
      if (!group.items.some(function (item) { return item.name === range; })) group.items.push(MonsterXml.makeItem(range, ""));
    });
    await queueSave(monster);
    rerenderSheet();
    refreshChat(monster);
  }

  async function syncSkills(monster, sectionId) {
    const notes = findSection(monster, sectionId);
    if (!notes) return;
    const text = notes.items.map(function (item) { return item.name.trim(); }).filter(Boolean).join("\n");
    let target = null;
    for (let i = 0; i < monster.sections.length && !target; i++) {
      target = monster.sections[i].items.find(function (item) { return item.name === "特殊能力"; }) || null;
    }
    if (!target) {
      const combat = monster.sections.find(function (group) { return group.name === "戦闘情報"; });
      if (!combat) {
        toast("「特殊能力」という項目がありません");
        return;
      }
      target = MonsterXml.makeItem("特殊能力", text, { xmlType: "note" });
      combat.items.push(target);
    } else {
      target.value = text;
      target.xmlType = "note";
    }
    await queueSave(monster);
    rerenderSheet('[data-item="' + CSS.escape(target.id) + '"][data-prop="value"]');
    toast("特殊能力へ見出しを写しました");
  }

  function applySymbol(monster, itemId, symbol) {
    const item = findItem(monster, itemId);
    if (!item) return;
    const symbols = ["〇", "▶", "☆", "💬", "△", "●"];
    let name = item.name;
    symbols.forEach(function (mark) {
      if (name.startsWith(mark)) name = name.slice(mark.length);
    });
    item.name = symbol + name;
    const input = document.querySelector('[data-item="' + CSS.escape(itemId) + '"][data-prop="name"]');
    if (input) {
      input.value = item.name;
      input.focus();
    }
    touch(monster);
  }

  function scheduleSave(monster) {
    setStatus("保存しています…");
    clearTimeout(saveTimer);
    const id = monster.id;
    saveTimer = setTimeout(function () {
      saveChain = saveChain.then(function () { return persistById(id); }).catch(function (err) {
        console.error(err);
        setStatus("保存に失敗");
        toast("保存に失敗しました");
      });
    }, 280);
  }

  function queueSave(monster) {
    clearTimeout(saveTimer);
    const id = monster.id;
    saveChain = saveChain.then(function () { return persistById(id); });
    return saveChain;
  }

  async function persistById(id) {
    if (state.template && state.template.id === id) {
      await saveTemplate();
      return;
    }
    const monster = state.monsters.find(function (entry) { return entry.id === id; });
    if (!monster) return;
    setStatus("保存しています…");
    try {
      await dbPut(monster);
    } catch (err) {
      dbPromise = null;
      await dbPut(monster);
    }
    setStatus("このブラウザに保存済み");
  }

  function stamp(date) {
    const d = date || new Date();
    const p = function (n) { return String(n).padStart(2, "0"); };
    return {
      day: d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()),
      hm: p(d.getHours()) + p(d.getMinutes())
    };
  }

  function fileSafe(name) {
    return String(name || "").replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim() || "monster";
  }

  function zipName(monster, when) {
    const time = when || stamp();
    return "xml_" + fileSafe(monster.name) + "_" + time.day + "_" + time.hm + ".zip";
  }

  async function filesFor(monster) {
    let imageEntry = null;
    if (monster.image && monster.image.blob) {
      const data = new Uint8Array(await monster.image.blob.arrayBuffer());
      const hash = sha256(data);
      monster.image.hash = hash;
      const ext = monster.image.ext || "png";
      imageEntry = { name: hash + "." + ext, data: data };
    }
    const xml = MonsterXml.build(Object.assign({}, monster, {
      chatCustom: paletteChat(monster),
      buffPalette: paletteBuff(monster)
    }));
    const files = [
      { name: "data.xml", data: new TextEncoder().encode(xml) },
      { name: "imagetag.xml", data: new TextEncoder().encode(MonsterXml.imageTag()) }
    ];
    if (imageEntry) files.push(imageEntry);
    return files;
  }

  function downloadBytes(bytes, filename, mime) {
    const blob = new Blob([bytes], { type: mime || "application/zip" });
    const a = document.createElement("a");
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2500);
  }

  async function exportOne(monster) {
    const variant = activeVariant(monster);
    const model = variant ? bake(monster, variant) : monster;
    if (!String(model.name).trim()) {
      toast("名前を入れてから書き出してください");
      const input = document.querySelector('[data-bind="name"]');
      if (input) input.focus();
      return;
    }
    busy = true;
    try {
      await queueSave(monster);
      const name = zipName(model);
      const zip = await Zip.pack(await filesFor(model));
      downloadBytes(zip, name);
      toast(name + " を保存しました");
    } finally {
      busy = false;
    }
  }

  async function exportAll() {
    const named = state.monsters.filter(function (monster) { return String(monster.name).trim(); });
    if (!named.length) {
      toast("名前のあるモンスターがありません");
      return;
    }
    busy = true;
    setStatus("書き出しています…");
    try {
      const when = stamp();
      const used = new Set();
      const nested = [];
      const units = [];
      named.forEach(function (monster) {
        units.push(monster);
        (monster.variants || []).forEach(function (variant) {
          units.push(bake(monster, variant));
        });
      });
      for (let i = 0; i < units.length; i++) {
        const inner = await Zip.pack(await filesFor(units[i]));
        let name = zipName(units[i], when);
        let n = 2;
        while (used.has(name)) {
          name = name.replace(/\.zip$/, "_" + n + ".zip");
          n += 1;
        }
        used.add(name);
        nested.push({ name: name, data: inner });
      }
      const zip = await Zip.pack(nested);
      const outer = "sw25_モンスター図鑑_" + when.day + "_" + when.hm + ".zip";
      downloadBytes(zip, outer);
      const skipped = state.monsters.length - named.length;
      const diffs = units.length - named.length;
      const lead = named.length + "体" + (diffs ? "と差分" + diffs + "件" : "");
      toast(skipped
        ? lead + "を書き出しました。名前のない" + skipped + "体は入れていません。"
        : lead + "を、駒ごとのzipにまとめました");
    } finally {
      busy = false;
      setStatus("保存済み");
    }
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(",")[1] || ""); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  function base64ToBlob(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || "application/octet-stream" });
  }

  async function toPlain(monster) {
    const image = monster.image;
    const copy = JSON.parse(JSON.stringify(Object.assign({}, monster, { image: null })));
    if (image && image.blob) {
      copy.image = {
        hash: image.hash || sha256(new Uint8Array(await image.blob.arrayBuffer())),
        mime: image.mime || "image/png",
        ext: image.ext || "png",
        base64: await blobToBase64(image.blob)
      };
    } else {
      copy.image = null;
    }
    return copy;
  }

  function prepare(raw) {
    if (raw.image && raw.image.base64 && !raw.image.blob) {
      raw.image.blob = base64ToBlob(raw.image.base64, raw.image.mime || "image/png");
    }
    if (raw.image) delete raw.image.base64;
    if (raw.image && !raw.image.blob) raw.image = null;
    delete raw.imageIds;
    return MonsterXml.normalize(raw);
  }

  function catalogJson(kind) {
    const payload = {
      format: "sw25-bestiary-catalog",
      version: 1,
      kind: kind,
      exportedAt: new Date().toISOString()
    };
    if (kind === "magic" || kind === "both") payload.magic = state.magic;
    if (kind === "arts" || kind === "both") payload.arts = state.arts;
    return payload;
  }

  function exportCatalog(kind) {
    const magicCount = state.magic.schools.length;
    const artsCount = state.arts.items.length;
    if (kind === "magic" && !magicCount) {
      toast("書き出す魔法系統がありません");
      return;
    }
    if (kind === "arts" && !artsCount) {
      toast("書き出す練技がありません");
      return;
    }
    if (kind === "both" && !magicCount && !artsCount) {
      toast("書き出す魔法系統も練技もありません");
      return;
    }
    const when = stamp();
    const labels = { magic: "魔法系統", arts: "練技", both: "魔法と練技" };
    const name = "sw25_" + labels[kind] + "_" + when.day + "_" + when.hm + ".json";
    downloadBytes(new TextEncoder().encode(JSON.stringify(catalogJson(kind), null, 2)), name, "application/json");
    toast(labels[kind] + "のJSONを保存しました。ほかの図鑑の「読み込む」から共有できます");
  }

  function catalogFromJson(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (Array.isArray(data.monsters) || Array.isArray(data.sections)) return null;
    if (data.format && data.format !== "sw25-bestiary-catalog" && data.format !== "sw25-bestiary") return null;
    const magic = data.magic || (Array.isArray(data.schools) ? { schools: data.schools } : null);
    const arts = data.arts || (Array.isArray(data.items) && !magic ? { items: data.items } : null);
    if (!magic && !arts) return null;
    return { magic: magic, arts: arts };
  }

  function mergeById(localList, incomingList) {
    const next = localList.slice();
    incomingList.forEach(function (item) {
      const index = next.findIndex(function (entry) { return entry.id === item.id; });
      if (index >= 0) next[index] = item;
      else next.push(item);
    });
    return next;
  }

  async function importCatalog(catalog) {
    const magic = catalog.magic ? normalizeCatalog(catalog.magic) : null;
    const arts = catalog.arts ? normalizeArts(catalog.arts) : null;
    const magicCount = magic ? magic.schools.length : 0;
    const artsCount = arts ? arts.items.length : 0;
    if (!magicCount && !artsCount) throw new Error("魔法系統も練技も入っていません");
    const hasLocal = (magic && state.magic.schools.length) || (arts && state.arts.items.length);
    if (hasLocal && !confirm("読み込んだデータを、今ある魔法系統と練技へ追加します。同じIDは上書きします。")) return;
    if (magic) {
      state.magic = { schools: mergeById(state.magic.schools, magic.schools) };
      if (!state.schoolId || !state.magic.schools.some(function (school) { return school.id === state.schoolId; })) {
        state.schoolId = (state.magic.schools[0] || {}).id || null;
      }
      await dbSetMeta("magic", state.magic);
    }
    if (arts) {
      state.arts = { items: mergeById(state.arts.items, arts.items) };
      await dbSetMeta("arts", state.arts);
    }
    renderList();
    if (state.page === "magic") renderMagic();
    else if (state.page === "arts") renderArts();
    else renderSheet();
    const bits = [];
    if (magic) bits.push("魔法系統 " + magicCount + "件");
    if (arts) bits.push("練技 " + artsCount + "件");
    toast(bits.join("、") + "を読み込みました。同じIDは上書きしています");
  }

  async function exportBook() {
    if (!state.monsters.length) {
      toast("図鑑は空です");
      return;
    }
    busy = true;
    try {
      const monsters = [];
      for (let i = 0; i < state.monsters.length; i++) monsters.push(await toPlain(state.monsters[i]));
      const book = {
        format: "sw25-bestiary",
        version: 1,
        exportedAt: new Date().toISOString(),
        monsters: monsters,
        magic: state.magic,
        arts: state.arts
      };
      const when = stamp();
      const name = "sw25_モンスター図鑑_" + when.day + "_" + when.hm + ".json";
      downloadBytes(new TextEncoder().encode(JSON.stringify(book, null, 2)), name, "application/json");
      toast("図鑑JSONを保存しました。モンスター、魔法、練技が入っています");
    } finally {
      busy = false;
    }
  }

  async function onImportFile(file) {
    const name = file.name.toLowerCase();
    busy = true;
    try {
      if (name.endsWith(".json") || file.type === "application/json") {
        const data = JSON.parse(await file.text());
        const catalog = catalogFromJson(data);
        if (catalog) {
          await importCatalog(catalog);
          return;
        }
        await importBook(data);
        return;
      }
      if (name.endsWith(".xml") || file.type === "text/xml" || file.type === "application/xml") {
        const monster = prepare(MonsterXml.parse(await file.text()));
        await adopt(monster);
        toast("XMLを図鑑に追加しました");
        return;
      }
      if (name.endsWith(".zip") || file.type === "application/zip") {
        const monster = await monsterFromZip(await file.arrayBuffer());
        await adopt(monster);
        toast((monster.image ? "画像つきで" : "") + "ZIPを図鑑に追加しました");
        return;
      }
      throw new Error("JSON、XML、ZIP を選んでください");
    } finally {
      busy = false;
    }
  }

  async function importBook(data) {
    let list = null;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.monsters)) list = data.monsters;
    else if (data && Array.isArray(data.sections)) list = [data];
    if (!list) throw new Error("図鑑のJSONではありません");
    if (data && data.magic) {
      state.magic = normalizeCatalog(data.magic);
      state.schoolId = (state.magic.schools[0] || {}).id || null;
      await dbSetMeta("magic", state.magic);
    }
    if (data && data.arts) {
      state.arts = normalizeArts(data.arts);
      await dbSetMeta("arts", state.arts);
    }
    state.page = "bestiary";
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      const monster = prepare(list[i]);
      const index = state.monsters.findIndex(function (entry) { return entry.id === monster.id; });
      if (index >= 0) {
        clearUrl(monster.id);
        state.monsters[index] = monster;
      } else {
        state.monsters.push(monster);
      }
      await dbPut(monster);
      state.selectedId = monster.id;
      state.variantId = null;
      count += 1;
    }
    renderList();
    renderSheet();
    toast(count + "体を読み込みました。同じIDは上書きしています");
  }

  async function adopt(monster) {
    monster.id = MonsterXml.uid();
    monster.updatedAt = Date.now();
    state.monsters.push(monster);
    state.selectedId = monster.id;
    state.variantId = null;
    state.preview = false;
    await queueSave(monster);
    renderList();
    renderSheet();
  }

  async function monsterFromZip(buffer) {
    const files = await Zip.unpack(buffer);
    const xmlFile = files.find(function (file) { return /(^|\/)data\.xml$/i.test(file.name.replace(/\\/g, "/")); });
    if (!xmlFile) throw new Error("data.xml が入っていません");
    const xml = new TextDecoder().decode(xmlFile.data);
    const monster = MonsterXml.parse(xml);
    const ids = monster.imageIds || [];
    delete monster.imageIds;
    const images = files.filter(function (file) {
      return /\.(png|jpe?g|gif|webp)$/i.test(file.name) && !/\/$/.test(file.name);
    });
    let imageFile = images.find(function (file) {
      return ids.some(function (id) { return file.name.indexOf(id) >= 0; });
    });
    if (!imageFile && images.length === 1) imageFile = images[0];
    if (imageFile) {
      const hash = sha256(imageFile.data);
      const extMatch = imageFile.name.match(/\.([a-z0-9]+)$/i);
      let ext = extMatch ? extMatch[1].toLowerCase() : "png";
      if (ext === "jpeg") ext = "jpg";
      const mime = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" }[ext] || "image/png";
      monster.image = {
        hash: hash,
        mime: mime,
        ext: ext,
        blob: new Blob([imageFile.data], { type: mime })
      };
    }
    return prepare(monster);
  }

  function extOf(file) {
    const match = file.name.match(/\.([a-z0-9]+)$/i);
    let ext = match ? match[1].toLowerCase() : "";
    if (!ext) {
      ext = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }[file.type] || "";
    }
    if (ext === "jpeg") ext = "jpg";
    return ext;
  }

  async function setMonsterImage(monster, file) {
    const ext = extOf(file);
    if (["png", "jpg", "gif", "webp"].indexOf(ext) < 0) {
      toast("使える画像は PNG / JPG / GIF / WEBP です");
      return;
    }
    const data = new Uint8Array(await file.arrayBuffer());
    const hash = sha256(data);
    const mime = file.type || { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" }[ext];
    clearUrl(monster.id);
    monster.image = { hash: hash, mime: mime, ext: ext, blob: new Blob([data], { type: mime }) };
    await queueSave(monster);
    rerenderSheet();
    renderList();
    toast("画像を付けました");
  }

  async function onDrop(e) {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    document.querySelectorAll(".portrait").forEach(function (el) { el.classList.remove("is-drag"); });
    try {
      if (/\.(zip|xml|json)$/i.test(file.name)) {
        await onImportFile(file);
        return;
      }
      const onSheet = e.target.closest && e.target.closest("#main");
      if (file.type.indexOf("image/") === 0 || /\.(png|jpe?g|gif|webp)$/i.test(file.name)) {
        if (onSheet && current()) {
          await setMonsterImage(current(), file);
          return;
        }
        toast("画像は、開いているモンスターの上にドロップしてください");
        return;
      }
      toast("読み込めるのは JSON、XML、ZIP です");
    } catch (err) {
      showError(err);
    }
  }

  function loadPref() {
    try {
      return JSON.parse(localStorage.getItem(PREF_KEY) || "{}") || {};
    } catch (err) {
      return {};
    }
  }

  function savePref() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({ sort: state.sort }));
    } catch (err) {
      /* 設定が残らなくても図鑑自体は動く */
    }
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      const req = indexedDB.open("sw25-bestiary", 1);
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains("monsters")) db.createObjectStore("monsters", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      };
      req.onsuccess = function () {
        const db = req.result;
        db.onclose = function () { dbPromise = null; };
        db.onversionchange = function () {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = function () { reject(req.error); };
    });
  }

  function db() {
    if (!dbPromise) {
      dbPromise = openDb().catch(function (err) {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  function idb(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  async function dbAll() {
    const base = await db();
    return idb(base.transaction("monsters").objectStore("monsters").getAll());
  }

  async function dbPut(monster) {
    const base = await db();
    const tx = base.transaction("monsters", "readwrite");
    tx.objectStore("monsters").put(monster);
    await new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error || new Error("保存を中断しました")); };
    });
  }

  async function dbDelete(id) {
    const base = await db();
    const tx = base.transaction("monsters", "readwrite");
    tx.objectStore("monsters").delete(id);
    await new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  async function dbClear() {
    const base = await db();
    const tx = base.transaction("monsters", "readwrite");
    tx.objectStore("monsters").clear();
    await new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  async function dbGetMeta(key) {
    const base = await db();
    return idb(base.transaction("meta").objectStore("meta").get(key));
  }

  async function dbSetMeta(key, value) {
    const base = await db();
    const tx = base.transaction("meta", "readwrite");
    tx.objectStore("meta").put(value, key);
    await new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
    });
  }

  function bind() {
    document.getElementById("app").addEventListener("click", function (e) {
      handleClick(e).catch(showError);
    });
    document.getElementById("main").addEventListener("input", onInput);
    document.getElementById("main").addEventListener("focusout", onFocusOut);
    document.getElementById("main").addEventListener("keydown", onSheetTab);
    document.getElementById("sort").addEventListener("change", function (e) {
      state.sort = e.target.value;
      savePref();
      renderList();
    });
    document.getElementById("category").addEventListener("change", function (e) {
      state.category = e.target.value;
      renderList();
    });
    document.getElementById("search").addEventListener("input", function (e) {
      state.query = e.target.value;
      renderList();
    });
    document.getElementById("file-import").addEventListener("change", function (e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      onImportFile(file).catch(showError);
    });
    document.getElementById("file-image").addEventListener("change", function (e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      const monster = current();
      if (!file || !monster) return;
      setMonsterImage(monster, file).catch(showError);
    });
    document.addEventListener("dragover", function (e) {
      if (!e.dataTransfer) return;
      const types = Array.from(e.dataTransfer.types || []);
      if (types.indexOf("Files") < 0) return;
      e.preventDefault();
      const portrait = e.target.closest && e.target.closest(".portrait");
      document.querySelectorAll(".portrait").forEach(function (el) {
        el.classList.toggle("is-drag", el === portrait);
      });
    });
    document.addEventListener("dragleave", function (e) {
      if (e.target === document.documentElement) {
        document.querySelectorAll(".portrait").forEach(function (el) { el.classList.remove("is-drag"); });
      }
    });
    document.addEventListener("drop", onDrop);
    document.addEventListener("click", function (e) {
      const menu = document.querySelector("details.menu");
      if (menu && !menu.contains(e.target)) menu.open = false;
    });
    document.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (state.page === "magic") {
          dbSetMeta("magic", state.magic).then(function () { toast("魔法データを保存しました"); }).catch(showError);
          return;
        }
        if (state.page === "arts") {
          dbSetMeta("arts", state.arts).then(function () { toast("練技データを保存しました"); }).catch(showError);
          return;
        }
        if (state.page === "template") {
          saveTemplate().then(function () { toast("初期形式を保存しました"); }).catch(showError);
          return;
        }
        const monster = current();
        if (!monster) return;
        queueSave(monster).then(function () { toast("保存しました"); }).catch(showError);
      }
    });
  }

  function showStorageNote(text) {
    const el = document.getElementById("storage-note");
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
  }

  async function flushLocalSaves() {
    const jobs = [];
    if (state.page === "magic") jobs.push(dbSetMeta("magic", state.magic));
    if (state.page === "arts") jobs.push(dbSetMeta("arts", state.arts));
    if (state.template) jobs.push(saveTemplate());
    const monster = state.monsters.find(function (entry) { return entry.id === state.selectedId; });
    if (monster) jobs.push(queueSave(monster));
    await Promise.all(jobs);
  }

  async function init() {
    bind();
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") flushLocalSaves().catch(function () {});
    });
    window.addEventListener("pagehide", function () {
      flushLocalSaves().catch(function () {});
    });
    if (!sha256.selfCheck() || !Zip.selfCheck()) {
      toast("内部チェックに失敗しました。画像つきの出力がずれることがあります");
    }
    const pref = loadPref();
    if (pref.sort) state.sort = pref.sort;
    const sort = document.getElementById("sort");
    if (sort.querySelector('option[value="' + state.sort + '"]')) sort.value = state.sort;
    setStatus("読み込み中");
    try {
      const rows = await dbAll();
      state.magic = normalizeCatalog(await dbGetMeta("magic"));
      state.arts = normalizeArts(await dbGetMeta("arts"));
      state.template = normalizeTemplate(await dbGetMeta("template"));
      state.monsters = rows.map(prepare).filter(function (monster) {
        return monster && monster.id && monster.id !== "sample-pack-leader";
      });
      if (!(await dbGetMeta("initialized"))) await dbSetMeta("initialized", true);
      if (!(await dbGetMeta("template"))) await dbSetMeta("template", JSON.parse(JSON.stringify(Object.assign({}, state.template, { image: null }))));
      setStatus("このブラウザに保存済み");
    } catch (err) {
      console.error(err);
      state.template = defaultTemplate();
      toast("このブラウザの保存領域を開けませんでした");
      setStatus("保存できません");
    }
    ensureSelection();
    renderList();
    renderSheet();
    if (location.protocol === "file:") {
      showStorageNote("ファイルを直接開いています。データはこのブラウザに残りますが、公開ページで開くと保存が安定します。");
    }
  }

  init().catch(showError);
})();
