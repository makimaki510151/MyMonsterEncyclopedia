/* 駒XML（data.xml）との変換。 */
const MonsterXml = (function () {
  const DEFAULT_BUFF_PALETTE = "コントローラ入力例：\nマッスルベアー DB+2 3\nクリティカルレイ A 18\nセイクリッドウェポン 命+1攻+2 18";

  const CHARACTER_ATTRS = [
    ["location.name", "table"],
    ["location.x", "625"],
    ["location.y", "500"],
    ["posZ", "0"],
    ["isAltitudeIndicate", "true"],
    ["isLock", "false"],
    ["rotate", "0"],
    ["roll", "0"],
    ["model3dEnabled", "true"],
    ["model3dName", ""],
    ["model3dIdentifier", ""],
    ["model3dScale", "100"],
    ["model3dYaw", "0"],
    ["model3dFrontVersion", "0"],
    ["isDropShadow", "false"],
    ["hideInventory", "false"],
    ["visibility", "public"],
    ["secretDetails", null],
    ["nonTalkFlag", "false"],
    ["memo", ""],
    ["overViewWidth", "270"],
    ["overViewMaxHeight", "250"],
    ["specifyKomaImageFlag", "true"],
    ["komaImageHeignt", "150"],
    ["flatIconFitMode", "auto"],
    ["flatIconZoom", "100"],
    ["flatIconOffsetX", "50"],
    ["flatIconOffsetY", "50"],
    ["statusBarEnabled", "false"],
    ["statusBarResources", "[]"],
    ["statusBarShowValues", "true"],
    ["chatColorCode.0", "#000000"],
    ["chatColorCode.1", "#FF0000"],
    ["chatColorCode.2", "#0099FF"],
    ["syncDummyCounter", "0"],
    ["statusMarkerIds", "[]"],
    ["ownerPeerIds", "[]"],
    ["ownerUserIds", "[]"],
    ["sightEnabled", "false"],
    ["sightMode", "normal"],
    ["sightRadius", "6"],
    ["sightUnlimited", "false"],
    ["lightSourceEnabled", "false"],
    ["lightRadius", "3"],
    ["lightColor", "#ffaa44"],
    ["lightIntensity", "0.8"],
    ["lightType", "torch"],
    ["lightShape", "circle"],
    ["lightConeAngle", "60"],
    ["superiorDarknessEnabled", "false"],
    ["superiorDarknessRadius", "3"],
    ["autoBuffsJson", "[]"],
    ["autoSoundTriggersJson", "[]"]
  ];

  function uid() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function makeItem(name, value, extra) {
    return Object.assign({
      id: uid(),
      name: name == null ? "" : String(name),
      value: value == null ? "" : String(value),
      xmlType: "",
      current: "",
      linked: false,
      autoFixed: false,
      currentFollows: true
    }, extra || {});
  }

  function section(name, kind, items) {
    return { id: uid(), name: name, kind: kind, items: items || [] };
  }

  function blank() {
    return {
      id: uid(),
      name: "",
      size: "1",
      altitude: "0",
      initiative: "0",
      initiativeFormula: "",
      secretDetails: true,
      posCurrent: "0",
      posMax: "0",
      iconCurrent: "0",
      iconMax: "1",
      buffName: "バフ/デバフ",
      buffValue: "",
      buffPalette: DEFAULT_BUFF_PALETTE,
      chatCustom: null,
      image: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      sections: [
        section("リソース", "resource", [
          makeItem("HP", "", { xmlType: "numberResource", current: "" }),
          makeItem("MP", "", { xmlType: "numberResource", current: "" })
        ]),
        section("戦闘情報", "fields", [
          makeItem("防護", ""),
          makeItem("特殊能力", "", { xmlType: "note" }),
          makeItem("弱点", "")
        ]),
        section("能力", "fields", [
          makeItem("レベル", ""),
          makeItem("先制値", "", { linked: true }),
          makeItem("生命抵抗力", ""),
          makeItem("生命抵抗力固定値", "", { autoFixed: true }),
          makeItem("精神抵抗力", ""),
          makeItem("精神抵抗力固定値", "", { autoFixed: true }),
          makeItem("命中力", ""),
          makeItem("命中力固定値", "", { autoFixed: true }),
          makeItem("攻撃方法", ""),
          makeItem("打撃点", ""),
          makeItem("回避力", ""),
          makeItem("回避力固定値", "", { autoFixed: true })
        ]),
        section("基本情報", "fields", [
          makeItem("名前", "", { linked: true }),
          makeItem("知能", ""),
          makeItem("知覚", ""),
          makeItem("反応", ""),
          makeItem("穢れ", "0"),
          makeItem("言語", ""),
          makeItem("生息地", ""),
          makeItem("知名度/弱点", ""),
          makeItem("先制値", "", { linked: true }),
          makeItem("移動速度", ""),
          makeItem("モンスター区別", ""),
          makeItem("参照", "")
        ]),
        section("特殊行動", "notes", []),
        section("戦利品", "loot", [
          makeItem("2~3", ""),
          makeItem("4~8", ""),
          makeItem("9~10", ""),
          makeItem("11~", "")
        ]),
        section("説明", "text", [
          makeItem("", "", { xmlType: "note" })
        ])
      ]
    };
  }

  function xmlSafe(value) {
    return String(value == null ? "" : value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  }

  function escapeText(value) {
    return xmlSafe(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function escapeAttr(value) {
    return escapeText(value).replace(/"/g, "&quot;");
  }

  function statNames(monster) {
    const names = new Set();
    (monster.sections || []).forEach(function (group) {
      if (group.kind === "notes" || group.kind === "text" || group.kind === "loot") return;
      group.items.forEach(function (item) {
        if (item.name) names.add(item.name);
      });
    });
    return names;
  }

  function compareSuffix(a, b) {
    if (a === b) return 0;
    if (a === "") return -1;
    if (b === "") return 1;
    const na = parseInt(a, 10);
    const nb = parseInt(b, 10);
    if (String(na) === a && String(nb) === b) return na - nb;
    return a.localeCompare(b, "ja");
  }

  function autoChat(monster) {
    const names = statNames(monster);
    const bases = [
      { key: "命中力", line: function (suf) { return "2d+{命中力" + suf + "} 【命中" + (suf ? suf : "") + "】"; } },
      { key: "打撃点", line: function (suf) {
        if (names.has("攻撃方法" + suf)) return "{打撃点" + suf + "} 【打撃点：{攻撃方法" + suf + "}】";
        return "{打撃点" + suf + "} 【打撃点】";
      } },
      { key: "回避力", line: function (suf) { return "2d+{回避力" + suf + "} 【回避" + (suf ? suf : "") + "】"; } },
      { key: "生命抵抗力", line: function (suf) { return "2d+{生命抵抗力" + suf + "} 【生命抵抗" + (suf ? suf : "") + "】"; } },
      { key: "精神抵抗力", line: function (suf) { return "2d+{精神抵抗力" + suf + "} 【精神抵抗" + (suf ? suf : "") + "】"; } }
    ];
    const suffixes = new Set();
    names.forEach(function (name) {
      bases.forEach(function (base) {
        if (!name.startsWith(base.key)) return;
        const suf = name.slice(base.key.length);
        if (suf.includes("固定")) return;
        suffixes.add(suf);
      });
    });
    const ordered = Array.from(suffixes).sort(compareSuffix);
    const lines = [];
    bases.forEach(function (base) {
      ordered.forEach(function (suf) {
        if (names.has(base.key + suf)) lines.push(base.line(suf));
      });
    });
    const loot = (monster.sections || []).find(function (s) { return s.kind === "loot"; });
    const lootLines = loot ? loot.items.filter(function (item) { return item.name.trim(); }).map(function (item) { return "{" + item.name + "}"; }) : [];
    if (lootLines.length) {
      if (lines.length) lines.push("");
      lines.push("###戦利品");
      lootLines.forEach(function (line) { lines.push(line); });
    }
    return lines.join("\n");
  }

  function effectiveType(group, item) {
    if (item.xmlType === "numberResource" || item.xmlType === "note") return item.xmlType;
    if (group.kind === "resource") return "numberResource";
    if (group.kind === "notes" || group.kind === "text") return "note";
    return "";
  }

  function renderData(group, item) {
    const type = effectiveType(group, item);
    const name = escapeAttr(item.name);
    if (type === "numberResource") {
      const max = item.value === "" ? "0" : xmlSafe(item.value);
      const cur = item.current === "" || item.current == null ? max : xmlSafe(String(item.current));
      return '        <data type="numberResource" currentValue="' + escapeAttr(cur) + '" name="' + name + '">' + escapeText(max) + "</data>";
    }
    if (type === "note") {
      return '        <data name="' + name + '" type="note">' + escapeText(item.value) + "</data>";
    }
    return '        <data name="' + name + '">' + escapeText(item.value) + "</data>";
  }

  function numberBlock(title, resName, current, max) {
    const mx = max === "" || max == null ? "0" : String(max);
    const cur = current === "" || current == null ? "0" : String(current);
    return [
      '      <data name="' + escapeAttr(title) + '">',
      '        <data type="numberResource" currentValue="' + escapeAttr(cur) + '" name="' + escapeAttr(resName) + '">' + escapeText(mx) + "</data>",
      "      </data>"
    ].join("\n");
  }

  function build(monster) {
    const secret = monster.secretDetails === false ? "false" : "true";
    const attrs = CHARACTER_ATTRS.map(function (pair) {
      const value = pair[0] === "secretDetails" ? secret : pair[1];
      return pair[0] + '="' + escapeAttr(value) + '"';
    }).join(" ");
    const hash = monster.image && monster.image.hash ? monster.image.hash : "null";
    const lines = [];
    lines.push('<?xml version="1.0" encoding="UTF-8"?>');
    lines.push("<character " + attrs + ">");
    lines.push('  <data name="character">');
    lines.push('    <data name="image">');
    lines.push('      <data type="image" name="imageIdentifier">' + escapeText(hash) + "</data>");
    lines.push('      <data type="image" name="imageIdentifier">null</data>');
    lines.push("    </data>");
    lines.push('    <data name="common">');
    lines.push('      <data name="name">' + escapeText(monster.name || "") + "</data>");
    lines.push('      <data name="size">' + escapeText(monster.size === "" || monster.size == null ? "1" : monster.size) + "</data>");
    lines.push('      <data name="altitude">' + escapeText(monster.altitude === "" || monster.altitude == null ? "0" : monster.altitude) + "</data>");
    lines.push('      <data name="initiative">' + escapeText(monster.initiative === "" || monster.initiative == null ? "0" : monster.initiative) + "</data>");
    lines.push('      <data name="initiativeFormula">' + escapeText(monster.initiativeFormula || "") + "</data>");
    lines.push("    </data>");
    lines.push('    <data name="detail">');
    (monster.sections || []).forEach(function (group) {
      lines.push('      <data name="' + escapeAttr(group.name) + '">');
      group.items.forEach(function (item) { lines.push(renderData(group, item)); });
      lines.push("      </data>");
    });
    lines.push(numberBlock("立ち絵位置", "POS", monster.posCurrent, monster.posMax));
    lines.push(numberBlock("コマ画像", "ICON", monster.iconCurrent, monster.iconMax));
    lines.push("    </data>");
    lines.push('    <data name="buff">');
    lines.push('      <data name="' + escapeAttr(monster.buffName || "バフ/デバフ") + '">' + escapeText(monster.buffValue || "") + "</data>");
    lines.push("    </data>");
    lines.push("  </data>");
    const chat = monster.chatCustom == null ? autoChat(monster) : monster.chatCustom;
    const buffPalette = monster.buffPalette == null ? DEFAULT_BUFF_PALETTE : monster.buffPalette;
    lines.push('  <chat-palette dicebot="SwordWorld2.5">' + escapeText(chat) + "</chat-palette>");
    lines.push('  <buff-palette dicebot="DiceBot">' + escapeText(buffPalette) + "</buff-palette>");
    lines.push("</character>");
    lines.push("");
    return lines.join("\n");
  }

  function imageTag() {
    return '<?xml version="1.0" encoding="UTF-8"?>\n<image-tag-list></image-tag-list>\n';
  }

  function kids(el) {
    return Array.from(el.children || []);
  }

  function tagIs(el, name) {
    return el.tagName && el.tagName.toLowerCase() === name;
  }

  function inferKind(name, items) {
    if (name === "戦利品") return "loot";
    if (name === "特殊行動") return "notes";
    if (name === "説明") return "text";
    if (items.length && items.every(function (item) { return item.xmlType === "numberResource"; })) return "resource";
    if (name !== "戦闘情報" && items.length && items.every(function (item) { return item.xmlType === "note"; })) return "notes";
    return "fields";
  }

  function itemFromElement(el) {
    const type = el.getAttribute("type") || "";
    const xmlType = type === "note" || type === "numberResource" ? type : "";
    const value = el.textContent == null ? "" : el.textContent;
    const current = el.getAttribute("currentValue");
    return {
      id: uid(),
      name: el.getAttribute("name") || "",
      value: value,
      xmlType: xmlType,
      current: current == null ? "" : current,
      linked: false,
      autoFixed: false,
      currentFollows: xmlType === "numberResource" && String(current == null ? "" : current) === String(value)
    };
  }

  function linkSameNames(monster) {
    const map = new Map();
    monster.sections.forEach(function (group) {
      if (group.kind === "loot" || group.kind === "notes" || group.kind === "text") return;
      group.items.forEach(function (item) {
        if (!item.name) return;
        if (!map.has(item.name)) map.set(item.name, []);
        map.get(item.name).push(item);
      });
    });
    map.forEach(function (items, name) {
      if (items.length < 2) return;
      if (name !== "名前" && name !== "先制値") return;
      const first = items[0].value;
      if (items.every(function (item) { return item.value === first; })) {
        items.forEach(function (item) { item.linked = true; });
      }
    });
  }

  function markAutoFixed(monster) {
    monster.sections.forEach(function (group) {
      group.items.forEach(function (item) {
        if (!item.name.endsWith("固定値")) return;
        const baseName = item.name.slice(0, -3);
        const base = group.items.find(function (other) { return other.name === baseName; });
        if (!base || !/^-?\d+$/.test(String(base.value).trim())) return;
        if (String(parseInt(base.value, 10) + 7) === String(item.value).trim()) item.autoFixed = true;
      });
    });
  }

  function normalize(monster) {
    const source = monster || {};
    source.id = source.id || uid();
    source.name = source.name == null ? "" : String(source.name);
    source.size = source.size == null || source.size === "" ? "1" : String(source.size);
    source.altitude = source.altitude == null || source.altitude === "" ? "0" : String(source.altitude);
    source.initiative = source.initiative == null || source.initiative === "" ? "0" : String(source.initiative);
    source.initiativeFormula = source.initiativeFormula == null ? "" : String(source.initiativeFormula);
    if (typeof source.secretDetails !== "boolean") source.secretDetails = source.secretDetails !== "false";
    source.posCurrent = source.posCurrent == null || source.posCurrent === "" ? "0" : String(source.posCurrent);
    source.posMax = source.posMax == null || source.posMax === "" ? "0" : String(source.posMax);
    source.iconCurrent = source.iconCurrent == null || source.iconCurrent === "" ? "0" : String(source.iconCurrent);
    source.iconMax = source.iconMax == null || source.iconMax === "" ? "1" : String(source.iconMax);
    source.buffName = source.buffName ? String(source.buffName) : "バフ/デバフ";
    source.buffValue = source.buffValue == null ? "" : String(source.buffValue);
    source.buffPalette = source.buffPalette == null ? DEFAULT_BUFF_PALETTE : String(source.buffPalette);
    if (source.chatCustom != null) source.chatCustom = String(source.chatCustom);
    else source.chatCustom = null;
    source.createdAt = source.createdAt || Date.now();
    source.updatedAt = source.updatedAt || Date.now();
    if (source.image && !source.image.blob && !source.image.base64) source.image = null;
    if (!Array.isArray(source.sections)) source.sections = [];
    source.sections.forEach(function (group) {
      group.id = group.id || uid();
      group.name = group.name == null ? "" : String(group.name);
      if (!group.kind) group.kind = "fields";
      if (!Array.isArray(group.items)) group.items = [];
      group.items.forEach(function (item) {
        item.id = item.id || uid();
        item.name = item.name == null ? "" : String(item.name);
        item.value = item.value == null ? "" : String(item.value);
        item.xmlType = item.xmlType === "note" || item.xmlType === "numberResource" ? item.xmlType : "";
        item.current = item.current == null ? "" : String(item.current);
        item.linked = !!item.linked;
        item.autoFixed = !!item.autoFixed;
        if (typeof item.currentFollows !== "boolean") {
          item.currentFollows = item.xmlType === "numberResource" && item.current === item.value;
        }
      });
    });
    const known = {};
    source.sections.forEach(function (group) {
      group.items.forEach(function (item) { known[item.id] = true; });
    });
    if (!Array.isArray(source.arts)) source.arts = [];
    const seenArt = {};
    source.arts = source.arts.map(function (entry) {
      if (typeof entry === "string") return entry;
      if (entry && entry.id && entry.on !== false) return String(entry.id);
      return "";
    }).filter(function (id) {
      if (!id || seenArt[id]) return false;
      seenArt[id] = true;
      return true;
    });
    if (!Array.isArray(source.magics)) source.magics = [];
    source.magics = source.magics.filter(function (pick) {
      return pick && pick.schoolId;
    }).map(function (pick) {
      return {
        schoolId: String(pick.schoolId),
        on: !!pick.on,
        level: pick.level == null ? "" : String(pick.level),
        power: pick.power == null ? "" : String(pick.power)
      };
    });
    if (!Array.isArray(source.variants)) source.variants = [];
    source.variants = source.variants.filter(function (variant) {
      return variant && typeof variant === "object";
    }).map(function (variant) {
      variant.id = variant.id || uid();
      variant.label = variant.label == null ? "" : String(variant.label);
      const items = {};
      const raw = variant.items && typeof variant.items === "object" && !Array.isArray(variant.items) ? variant.items : {};
      Object.keys(raw).forEach(function (id) {
        if (!known[id]) return;
        const over = raw[id];
        if (!over || typeof over !== "object") return;
        const next = {};
        if (over.value != null) next.value = String(over.value);
        if (over.current != null) next.current = String(over.current);
        if (Object.keys(next).length) items[id] = next;
      });
      variant.items = items;
      if (variant.chatCustom != null) variant.chatCustom = String(variant.chatCustom);
      else delete variant.chatCustom;
      return variant;
    });
    return source;
  }

  function parse(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (!doc || doc.getElementsByTagName("parsererror").length) throw new Error("XMLを読めませんでした");
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== "character") throw new Error("駒XMLではありません");
    const character = kids(root).find(function (el) {
      return tagIs(el, "data") && el.getAttribute("name") === "character";
    });
    if (!character) throw new Error("character のデータがありません");

    const monster = blank();
    monster.sections = [];
    monster.secretDetails = root.getAttribute("secretDetails") !== "false";

    const imageEl = kids(character).find(function (el) { return tagIs(el, "data") && el.getAttribute("name") === "image"; });
    monster.imageIds = [];
    if (imageEl) {
      kids(imageEl).forEach(function (el) {
        const text = (el.textContent || "").trim();
        if (text && text !== "null") monster.imageIds.push(text);
      });
    }

    const common = kids(character).find(function (el) { return tagIs(el, "data") && el.getAttribute("name") === "common"; });
    if (common) {
      kids(common).forEach(function (el) {
        const key = el.getAttribute("name");
        const text = el.textContent || "";
        if (key === "name") monster.name = text;
        if (key === "size") monster.size = text || "1";
        if (key === "altitude") monster.altitude = text || "0";
        if (key === "initiative") monster.initiative = text || "0";
        if (key === "initiativeFormula") monster.initiativeFormula = text;
      });
    }

    const detail = kids(character).find(function (el) { return tagIs(el, "data") && el.getAttribute("name") === "detail"; });
    if (detail) {
      kids(detail).forEach(function (el) {
        if (!tagIs(el, "data")) return;
        const name = el.getAttribute("name") || "";
        const items = kids(el).filter(function (child) { return tagIs(child, "data"); }).map(itemFromElement);
        if (name === "立ち絵位置") {
          const pos = items.find(function (item) { return item.name === "POS"; }) || items[0];
          if (pos) {
            monster.posCurrent = pos.current || "0";
            monster.posMax = pos.value || "0";
          }
          return;
        }
        if (name === "コマ画像") {
          const icon = items.find(function (item) { return item.name === "ICON"; }) || items[0];
          if (icon) {
            monster.iconCurrent = icon.current || "0";
            monster.iconMax = icon.value || "0";
          }
          return;
        }
        monster.sections.push({
          id: uid(),
          name: name,
          kind: inferKind(name, items),
          items: items
        });
      });
    }

    const buff = kids(character).find(function (el) { return tagIs(el, "data") && el.getAttribute("name") === "buff"; });
    if (buff) {
      const first = kids(buff).find(function (el) { return tagIs(el, "data"); });
      if (first) {
        monster.buffName = first.getAttribute("name") || "バフ/デバフ";
        monster.buffValue = first.textContent || "";
      }
    }

    const chatEl = kids(root).find(function (el) { return tagIs(el, "chat-palette"); });
    const buffPaletteEl = kids(root).find(function (el) { return tagIs(el, "buff-palette"); });
    if (buffPaletteEl) monster.buffPalette = buffPaletteEl.textContent || "";
    linkSameNames(monster);
    markAutoFixed(monster);
    if (!chatEl) monster.chatCustom = null;
    else {
      const chat = chatEl.textContent || "";
      const norm = function (text) { return String(text).replace(/\r\n/g, "\n").replace(/\s+$/, ""); };
      monster.chatCustom = norm(chat) === norm(autoChat(monster)) ? null : chat;
    }
    return normalize(monster);
  }

  return {
    uid: uid,
    makeItem: makeItem,
    blank: blank,
    autoChat: autoChat,
    build: build,
    parse: parse,
    normalize: normalize,
    imageTag: imageTag,
    defaultBuffPalette: DEFAULT_BUFF_PALETTE
  };
})();
