"use strict";
// Volet « Diagnostic de mon portefeuille » : lecture d'une capture d'ecran du compte titres sur le telephone
// (reconnaissance de texte tesseract.js, fichiers heberges avec l'application) puis diagnostic de gestionnaire
// a partir de regles ecrites a l'avance. Rien ne quitte le telephone. Diagnostic educatif, pas un conseil.

let diag = { etape: "envoi", lignes: lire("diag", []), progres: 0, message: "", image: null };
const LIMITE_LIGNE = 0.10, LIMITE_SECTEUR = 0.30;

// ---------- 1. lecture de l'image
function chargerScript(src) {
  return new Promise((ok, ko) => {
    if (window.Tesseract) return ok();
    const s = document.createElement("script");
    s.src = src; s.onload = ok; s.onerror = () => ko(new Error("script"));
    document.head.appendChild(s);
  });
}

async function preparerImage(fichier) {
  // agrandir x2, gris, noir et blanc : la lecture des petits chiffres est bien meilleure
  const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = URL.createObjectURL(fichier); });
  const k = Math.min(2, 3000 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const x = c.getContext("2d");
  x.imageSmoothingQuality = "high";
  x.drawImage(img, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    const v = g > 170 ? 255 : 0;
    p[i] = p[i + 1] = p[i + 2] = v;
  }
  x.putImageData(d, 0, 0);
  return { canvas: c, url: img.src };
}

async function lireImage(fichier) {
  diag = { ...diag, etape: "lecture", progres: 0.02, message: "Préparation de l'image…" };
  rendreDiag();
  try {
    const { canvas, url } = await preparerImage(fichier);
    diag.image = url;
    diag.message = "Chargement de l'outil de lecture (la première fois seulement)…"; majProgres();
    await chargerScript("ocr/tesseract.min.js");
    const base = new URL("ocr/", location.href).href;
    const worker = await Tesseract.createWorker("eng", 1, {
      workerPath: base + "worker.min.js", corePath: base, langPath: base.replace(/\/$/, ""), gzip: true,
      logger: (m) => {
        if (m.status === "recognizing text") { diag.progres = 0.35 + 0.65 * m.progress; diag.message = "Lecture du tableau…"; }
        else if (/load|initializ/.test(m.status)) { diag.progres = Math.max(diag.progres, 0.05 + 0.3 * (m.progress || 0)); }
        majProgres();
      }
    });
    await worker.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
    const { data } = await worker.recognize(canvas);
    await worker.terminate();
    diag.texte = data.text;
    const lignes = analyserTexte(data.text);
    diag.lignes = lignes;
    diag.etape = "verif";
    diag.message = lignes.length ? "" : "Aucune action reconnue sur l'image. Ajoute tes lignes à la main ci-dessous.";
    vibre(10);
  } catch (e) {
    diag.etape = "verif";
    diag.message = "La lecture de l'image n'a pas marché sur ce téléphone. Ajoute tes lignes à la main ci-dessous.";
  }
  rendreDiag();
}

function majProgres() {
  const b = document.getElementById("diagBarre"), t = document.getElementById("diagMsg");
  if (b) b.style.width = Math.round(diag.progres * 100) + "%";
  if (t) t.textContent = `${diag.message} ${Math.round(diag.progres * 100)} %`;
}

// ---------- 2. comprendre le texte lu
const SYMBOLES = () => D.actions.map((a) => a.s);
function distance(a, b) {
  const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return m[a.length][b.length];
}
function symboleDe(mot) {
  const m = mot.toUpperCase().replace(/0/g, "O").replace(/[^A-Z]/g, "");
  if (m.length < 4 || m.length > 6) return null;
  const s = SYMBOLES();
  if (s.includes(m)) return m;
  const proches = s.filter((x) => x.length === m.length && distance(x, m) === 1);
  return proches.length === 1 ? proches[0] : null;
}
function nombre(t) {
  // « 1 587,67 », « 7.455 » (point des milliers), « 2003.8 » (point decimal), « 24.000 »
  let x = t.replace(/[\s  ]/g, "").replace(/%$/, "");
  if (!/^\d+(?:[.,]\d+)*$/.test(x)) return null;
  x = x.replace(/\.(\d{3})(?=$|[.,])/g, "$1");
  x = x.replace(",", ".");
  const v = parseFloat(x);
  return isFinite(v) ? v : null;
}
function plausibilite(nums, cours) {
  // plus c'est haut, plus le decoupage est credible : quantite entiere, prix d'achat et cours proches du cours connu
  if (nums.length < 2 || !Number.isInteger(nums[0]) || nums[0] <= 0) return -1e9;
  let sc = 0;
  if (cours) {
    sc -= Math.abs(Math.log(nums[1] / cours));
    if (nums.length > 2) sc -= 4 * Math.abs(Math.log(nums[2] / cours));
    if (nums.length > 3 && Math.abs(nums[3] / (nums[0] * nums[2]) - 1) < 0.02) sc += 6;
  }
  if (nums[0] > 20000) sc -= 3;
  return sc;
}
function decouper(jetons, cours) {
  // essaie toutes les facons de regrouper « 6 1 587,67 1 645 » en nombres, garde la plus credible
  let meilleur = null, best = -1e9;
  const essai = (i, acc) => {
    if (acc.length === 4 || i >= jetons.length) {
      if (acc.length >= 2) { const v = plausibilite(acc, cours); if (v > best) { best = v; meilleur = acc.slice(); } }
      return;
    }
    let txt = "";
    for (let k = i; k < Math.min(jetons.length, i + 4); k++) {
      const j = jetons[k];
      if (k > i && !/^\d{3}(?:[.,]\d+)?$/.test(j)) break;
      if (k > i && /[.,]/.test(jetons[k - 1])) break;
      if (k === i && k + 1 < jetons.length && false) break;
      txt += j;
      const v = nombre(txt);
      if (v == null) break;
      acc.push(v); essai(k + 1, acc); acc.pop();
      if (k === i && !/^\d{1,3}$/.test(j)) break;  // un groupe de milliers commence par 1 a 3 chiffres
    }
  };
  essai(0, []);
  return meilleur || [];
}
function lireNombres(reste, cours) {
  const propre = reste.replace(/[  ]/g, " ").trim();
  // 1) colonnes separees par plusieurs espaces (mise en page conservee)
  const cols = propre.split(/\s{2,}/).map(nombre);
  const k = cols.findIndex((v) => v == null);
  const colsOk = k < 0 ? cols : cols.slice(0, k);
  if (colsOk.length >= 2 && plausibilite(colsOk, cours) > -3) return colsOk;
  // 2) sinon, meilleur decoupage des nombres separes par un espace
  const jetons = [];
  for (const j of propre.split(/\s+/)) { if (/^\d+(?:[.,]\d+)*%?$/.test(j) && !/%$/.test(j)) jetons.push(j); else break; }
  const d = decouper(jetons, cours);
  return d.length >= 2 ? d : colsOk;
}
function analyserTexte(texte) {
  const vues = new Set(), out = [];
  for (const brut of texte.split(/\n/)) {
    const mots = brut.trim().split(/\s+/);
    let s = null, k = 0;
    for (; k < Math.min(3, mots.length); k++) { s = symboleDe(mots[k]); if (s) break; }
    if (!s || vues.has(s)) continue;
    const a = action(s);
    const reste = brut.trim().slice(brut.trim().indexOf(mots[k]) + mots[k].length);
    const n = lireNombres(reste, a && a.cours);
    const ligne = { s, qte: null, cmp: null, doute: [] };
    if (n.length) ligne.qte = Math.round(n[0]);
    if (n.length > 1) ligne.cmp = n[1];
    const prix = n.length > 2 ? n[2] : null;
    if (!ligne.qte || ligne.qte > 100000) ligne.doute.push("quantité");
    if (!ligne.cmp || (a && a.cours && (ligne.cmp > a.cours * 15 || ligne.cmp < a.cours / 15))) ligne.doute.push("prix d'achat");
    if (prix && a && a.cours && Math.abs(prix / a.cours - 1) > 0.3) ligne.doute.push("cours lu différent du cours connu");
    vues.add(s); out.push(ligne);
  }
  return out;
}

// ---------- 3. le diagnostic de gestionnaire
const groupeDe = (secteur) => (GROUPES.find((g) => g[3] && g[3].includes(secteur)) || ["autre", "Autres", "•"]);
function analyserPortefeuille(lignes) {
  const L = lignes.filter((l) => l.s && l.qte > 0).map((l) => {
    const a = action(l.s) || { nom: l.s, s: l.s };
    const cours = a.cours || l.cmp || 0;
    const valeur = l.qte * cours, cout = l.qte * (l.cmp || cours);
    const e = a.etoiles ? a.etoiles.lt : null;
    const rdt = (a.rendement || 0) / 100;
    const feuC = (a.feu || {}).couleur || "gris";
    const sansDiv = !rdt;
    return { ...l, a, cours, valeur, cout, e, note: a.notes ? a.notes.lt : null, rdt, feu: feuC, sansDiv, groupe: groupeDe(a.secteur),
      faible: sansDiv && ((e != null && e <= 1) || feuC === "rouge") };  // ni dividende, ni bonne note : a remplacer
  });
  const total = L.reduce((t, l) => t + l.valeur, 0), cout = L.reduce((t, l) => t + l.cout, 0);
  L.forEach((l) => { l.poids = total ? l.valeur / total : 0; });
  const revenu = L.reduce((t, l) => t + l.valeur * l.rdt, 0);
  const secteurs = {};
  L.forEach((l) => { const g = l.groupe; secteurs[g[0]] = secteurs[g[0]] || { nom: g[1], ic: g[2], poids: 0 }; secteurs[g[0]].poids += l.poids; });
  const part = (f) => L.filter(f).reduce((t, l) => t + l.poids, 0);
  const m = { total, cout, revenu, rdt: total ? revenu / total : 0, n: L.length, secteurs,
    part1: part((l) => l.e != null && l.e <= 1), part45: part((l) => l.e >= 4), partFaibles: part((l) => l.faible) };
  // note du portefeuille sur 100 : qualite 40, repartition 30, revenu 15, solidite 15
  const qualite = L.reduce((t, l) => t + l.poids * (l.note ?? 30), 0);
  let repart = 30;
  L.forEach((l) => { if (l.poids > LIMITE_LIGNE) repart -= Math.min(10, (l.poids - LIMITE_LIGNE) * 100); });
  Object.values(secteurs).forEach((g) => { if (g.poids > LIMITE_SECTEUR) repart -= (g.poids - LIMITE_SECTEUR) * 60; });
  if (L.length < 6) repart -= (6 - L.length) * 3;
  const solid = L.reduce((t, l) => t + l.poids * ({ vert: 1, orange: 0.5, gris: 0.5, rouge: 0 }[l.feu]), 0);
  m.scores = { qualite: 0.4 * qualite, repartition: Math.max(0, repart), revenu: 15 * Math.min(1, m.rdt / 0.075), solidite: 15 * solid };
  m.score = Math.round(Object.values(m.scores).reduce((a, b) => a + b, 0));
  return { L, m };
}

function candidats(L, secteurs, exclure = new Set()) {
  // actions conseillees (portefeuille type, puis classement) : 4-5 etoiles d'abord, secteur pas deja trop lourd
  const tenus = new Map(L.map((l) => [l.s, l.poids]));
  const liste = [...D.portefeuilles.lt, ...D.classements.lt].filter((s, i, t) => t.indexOf(s) === i).map(action).filter((a) => a && a.cours && a.etoiles);
  return liste.filter((a) => !exclure.has(a.s) && !tenus.has(a.s) && a.etoiles.lt >= 3
    && ((secteurs[groupeDe(a.secteur)[0]] || {}).poids || 0) < LIMITE_SECTEUR && !(a.drapeaux || []).some((d) => /suspendu|peu liquide/i.test(d)))
    .sort((x, y) => (y.etoiles.lt - x.etoiles.lt) || (y.notes.lt - x.notes.lt));
}

function diagnostiquer(lignes) {
  const { L, m } = analyserPortefeuille(lignes);
  const taux = tauxOrdre();
  const profil = lire("profil", null) || "Équilibré";
  const problemes = [], forces = [];
  // concentration
  L.filter((l) => l.poids > LIMITE_LIGNE).sort((a, b) => b.poids - a.poids).forEach((l) => problemes.push({
    grav: l.poids > 0.15 ? 3 : 2, titre: `${l.a.nom} pèse ${nb(l.poids * 100, 0)} % du portefeuille`,
    texte: `Les gérants limitent une action à 10 % environ. Au-delà, une seule mauvaise nouvelle fait trop mal à tout le portefeuille.` }));
  Object.values(m.secteurs).filter((g) => g.poids > LIMITE_SECTEUR).forEach((g) => problemes.push({
    grav: g.poids > 0.45 ? 3 : 2, titre: `${g.nom} : ${nb(g.poids * 100, 0)} % du portefeuille`,
    texte: `Un secteur ne devrait pas dépasser 30 % environ. Si ce secteur traverse une mauvaise passe, une grande partie de ton argent est touchée en même temps.` }));
  const faibles = L.filter((l) => l.faible);
  if (faibles.length) problemes.push({ grav: m.partFaibles > 0.1 ? 3 : 2, titre: `${faibles.length} action${faibles.length > 1 ? "s" : ""} à remplacer`,
    texte: `${faibles.map((l) => l.a.nom).join(", ")} : ${faibles.length > 1 ? "elles ne versent" : "elle ne verse"} pas de dividende ou ${faibles.length > 1 ? "sont fragiles" : "est fragile"}, avec 1 étoile. Sur 2016-2025, les actions à 1★ ont gagné +2,6 % en moyenne sur un an, contre +15 % pour celles à 4-5★.` });
  if (m.part1 > 0.25) problemes.push({ grav: 2, titre: `${nb(m.part1 * 100, 0)} % du portefeuille en actions à 1★`, texte: "C'est beaucoup d'argent placé là où l'application voit le moins de chances de gain." });
  if (m.rdt < 0.05) problemes.push({ grav: 1, titre: `Dividendes faibles : ${nb(m.rdt * 100, 1)} % par an`, texte: `La moyenne de la BRVM est de ${nb(D.marche.rendement, 1)} %. Les dividendes sont la partie la plus sûre du gain en bourse.` });
  if (L.length < 5) problemes.push({ grav: 2, titre: `Seulement ${L.length} action${L.length > 1 ? "s" : ""}`, texte: "Avec moins de 5 sociétés, le risque est mal réparti." });
  const petites = L.filter((l) => l.valeur < 10000);
  if (petites.length >= 2) problemes.push({ grav: 1, titre: `${petites.length} petites lignes (moins de 10 000 FCFA)`, texte: "Elles comptent peu dans le résultat mais coûtent des frais à chaque achat ou vente. Mieux vaut moins de lignes, plus grosses." });
  problemes.sort((a, b) => b.grav - a.grav);
  // points forts
  const bonnes = L.filter((l) => l.e >= 4 || (l.e >= 3 && l.feu === "vert"));
  if (bonnes.length) forces.push(`${bonnes.map((l) => l.a.nom).join(", ")} : bien notée${bonnes.length > 1 ? "s" : ""} et solide${bonnes.length > 1 ? "s" : ""}.`);
  if (m.rdt >= 0.07) forces.push(`Bons dividendes : ${nb(m.rdt * 100, 1)} % par an, soit environ ${fcfa(m.revenu)}.`);
  if (L.length >= 8) forces.push(`${L.length} sociétés : le nombre de lignes est suffisant.`);
  if (!problemes.some((p) => p.grav >= 2)) forces.push("Ton argent est bien réparti entre les actions et les secteurs.");

  // plan en 3 temps
  const pris = new Set();
  const plan = [];
  const mensuel = lire("mensuel", 20000) * partActions(profil);
  const c1 = candidats(L, m.secteurs).filter((a) => a.cours * (1 + taux) <= mensuel);
  if (c1[0]) {
    const a = c1[0], q = Math.floor(mensuel / (a.cours * (1 + taux)));
    pris.add(a.s);
    plan.push({ quand: "Ce mois-ci", titre: `Acheter ${q} × ${a.nom}`, texte: `Avec ton argent du mois (${fcfa(mensuel)} en actions, profil ${profil.toLowerCase()}, météo ${{ soleil: "ensoleillée", nuageux: "nuageuse", pluie: "pluvieuse" }[D.meteo.code]}). ${a.etoiles.lt}★, dividende ${nb(a.rendement, 1)} %, secteur ${groupeDe(a.secteur)[1].toLowerCase()}. Tu n'as rien à vendre : ton portefeuille se rééquilibre déjà un peu.`, achats: [{ s: a.s, valeur: q * a.cours }] });
  }
  if (faibles.length) {
    const v = faibles.reduce((t, l) => t + l.valeur, 0);
    const cibles = candidats(L, m.secteurs, pris).filter((a, i, t) => t.findIndex((b) => groupeDe(b.secteur)[0] === groupeDe(a.secteur)[0]) === i).slice(0, 2);
    cibles.forEach((a) => pris.add(a.s));
    plan.push({ quand: "Dans les prochains mois", titre: `Remplacer ${faibles.length} action${faibles.length > 1 ? "s" : ""} faible${faibles.length > 1 ? "s" : ""}`, ventes: faibles.map((l) => ({ s: l.s, qte: l.qte, valeur: l.valeur })),
      texte: `Vendre ${faibles.map((l) => `${l.qte} ${l.a.nom}`).join(", ")} (environ ${fcfa(v)}), de préférence quand elles ont un peu remonté, puis acheter ${cibles.map((a) => `${a.nom} (${a.etoiles.lt}★)`).join(" et ") || "des actions à 4-5★"}. Frais estimés : ${fcfa(2 * v * taux)} (vente et rachat).`,
      achats: cibles.map((a) => ({ s: a.s, valeur: v / cibles.length })) });
  }
  const lourdes = L.filter((l) => l.poids > 0.12 && !l.faible && !(l.e >= 4 && l.poids <= 0.15));
  if (lourdes.length) {
    const ventes = lourdes.map((l) => {
      const x = (l.valeur - LIMITE_LIGNE * m.total) / l.cours;
      let q = Math.floor(x);
      if ((l.valeur - q * l.cours) / m.total > 0.15) q = Math.ceil(x);  // rester un peu au-dessus de 10 % plutot que vendre trop
      q = Math.min(l.qte - 1, Math.max(0, q));
      return { s: l.s, qte: q, valeur: q * l.cours, l };
    }).filter((x) => x.qte > 0);
    const v = ventes.reduce((t, x) => t + x.valeur, 0);
    const cibles = candidats(L, m.secteurs, pris).slice(0, 2);
    if (ventes.length) plan.push({ quand: "À ton bilan annuel", titre: "Alléger les actions trop lourdes", ventes,
      texte: `${ventes.map((x) => `vendre ${x.qte} ${x.l.a.nom} sur ${x.l.qte}`).join(", ")} pour ramener ${ventes.length > 1 ? "chacune" : "la ligne"} vers 10 à 15 % du portefeuille (environ ${fcfa(v)}), puis réinvestir dans ${cibles.map((a) => a.nom).join(" ou ") || "une action à 4-5★ d'un autre secteur"}.`.replace(/^v/, "V"),
      achats: cibles.map((a) => ({ s: a.s, valeur: v / Math.max(1, cibles.length) })) });
  }
  const garder = L.filter((l) => !l.faible && !lourdes.includes(l)).map((l) => l.a.nom);
  // apres le plan : meme argent, nouvelles lignes
  const apres = {};
  L.forEach((l) => { apres[l.s] = l.valeur; });
  plan.forEach((p) => {
    (p.ventes || []).forEach((x) => { apres[x.s] -= x.valeur; });
    (p.achats || []).forEach((x) => { apres[x.s] = (apres[x.s] || 0) + x.valeur * (1 - 2 * taux); });
  });
  const lignesApres = Object.entries(apres).filter(([, v]) => v > 1).map(([s, v]) => { const a = action(s); return { s, qte: v / (a && a.cours ? a.cours : 1), cmp: a && a.cours }; });
  const mApres = analyserPortefeuille(lignesApres).m;
  return { L, m, problemes, forces, plan, garder, mApres };
}

// ---------- 4. les ecrans
function anneauNote(score) {
  const r = 46, C = 2 * Math.PI * r, p = Math.max(0, Math.min(100, score)) / 100;
  const c = score >= 70 ? "#13874A" : score >= 50 ? "#1747C9" : score >= 35 ? "#B86E00" : "#C0362C";
  return `<svg width="112" height="112" viewBox="0 0 112 112" aria-hidden="true" class="anneau-p"><circle cx="56" cy="56" r="${r}" fill="none" stroke="#EEF2FA" stroke-width="10"/><circle cx="56" cy="56" r="${r}" fill="none" stroke="${c}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${(C * p).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 56 56)" style="--c:${C.toFixed(1)}"/><text x="56" y="54" text-anchor="middle" font-size="28" font-weight="800" fill="#0B1B47">${score}</text><text x="56" y="74" text-anchor="middle" font-size="12" fill="#5A6584">sur 100</text></svg>`;
}

function ecranDiagnostic() {
  const pf = lire("portefeuille", []);
  if (diag.etape === "envoi") return `
    <div class="carte">
      <h2>Diagnostic de mon portefeuille</h2>
      <p style="margin:0 0 14px">Envoie une capture d'écran de ton compte titres (l'écran avec Titre, Stock, Cmp, Prix). L'application la lit, puis te dit, comme un gérant de portefeuille, ce qui va bien, ce qui ne va pas et quoi faire.</p>
      <label class="bouton" for="diagPhoto" style="cursor:pointer">${ico('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>')}Choisir une capture d'écran</label>
      <input id="diagPhoto" type="file" accept="image/*" hidden>
      <div class="ligne" style="gap:8px;margin-top:10px">
        ${pf.length ? `<button class="bouton second" data-dmes>Utiliser Mes actions</button>` : ""}
        <button class="bouton second" data-dmain>Saisir à la main</button>
      </div>
      <div class="gris" style="margin-top:12px">🔒 L'image est lue sur ton téléphone et n'est envoyée nulle part.</div>
    </div>
    ${diag.lignes.length ? `<button class="carte appel" data-dvoir><span class="pict">📋</span><span><b>Revoir mon dernier diagnostic</b><div class="gris">${diag.lignes.length} lignes enregistrées</div></span>${ICONES.chev}</button>` : ""}
    <p class="gris" style="text-align:center">Diagnostic éducatif d'après les règles de l'application et des gérants de portefeuille. Ce n'est pas un conseil en investissement.</p>`;

  if (diag.etape === "lecture") return `
    <div class="carte" style="text-align:center">
      <div style="font-size:40px" class="pop">🔎</div>
      <h2>Lecture de ta capture…</h2>
      <div class="jauge" style="height:12px"><span id="diagBarre" style="width:${Math.round(diag.progres * 100)}%;background:var(--bleu);animation:none;transition:width .3s"></span></div>
      <div class="gris" id="diagMsg" style="margin-top:8px">${esc(diag.message)} ${Math.round(diag.progres * 100)} %</div>
      <div class="gris" style="margin-top:8px">La première fois, l'outil de lecture se télécharge (environ 7 Mo). Ensuite, c'est plus rapide.</div>
    </div>`;

  if (diag.etape === "verif") {
    const options = [...D.actions].sort((a, b) => a.nom.localeCompare(b.nom)).map((a) => `<option value="${a.s}">${esc(a.nom)} (${a.s})</option>`).join("");
    return `
    <div class="carte">
      <h2>Vérifie ce que j'ai lu</h2>
      <div class="gris" style="margin-bottom:10px">Compare avec ta capture et corrige si besoin : la quantité et le prix d'achat moyen (Cmp) comptent le plus.</div>
      ${diag.message ? `<div class="puce" style="margin-bottom:10px">⚠ ${esc(diag.message)}</div>` : ""}
      ${diag.image ? `<details class="aide" style="box-shadow:none;border:1px solid var(--ligne)"><summary><span>Voir ma capture</span>${ICONES.chev}</summary><div><img src="${diag.image}" alt="Ta capture d'écran" style="width:100%;border-radius:12px"></div></details>` : ""}
      <div class="dl-entete"><span>Action</span><span>Quantité</span><span>Prix moyen</span><span></span></div>
      ${diag.lignes.map((l, i) => `<div class="dl ${l.doute && l.doute.length ? "doute" : ""}">
        <select data-dchamp="s" data-i="${i}" aria-label="Action">${options.replace(`value="${l.s}"`, `value="${l.s}" selected`)}</select>
        <input data-dchamp="qte" data-i="${i}" type="number" inputmode="numeric" min="0" value="${l.qte ?? ""}" aria-label="Quantité">
        <input data-dchamp="cmp" data-i="${i}" type="number" inputmode="decimal" min="0" step="any" value="${l.cmp ?? ""}" aria-label="Prix d'achat moyen">
        <button class="dl-x" data-dsuppr="${i}" aria-label="Retirer la ligne">✕</button>
        ${l.doute && l.doute.length ? `<small>À vérifier : ${esc(l.doute.join(", "))}</small>` : ""}
      </div>`).join("")}
      <button class="bouton second" data-dajout style="margin-top:10px">+ Ajouter une ligne</button>
    </div>
    <button class="bouton" data-dlancer ${diag.lignes.length ? "" : "disabled"}>Voir le diagnostic</button>
    <button class="bouton second" data-drecommencer style="margin-top:10px">Recommencer</button>`;
  }

  // resultat
  const r = diagnostiquer(diag.lignes);
  const { m } = r;
  const pv = m.total - m.cout;
  const mot = m.score >= 70 ? "Bien construit" : m.score >= 50 ? "Correct, à améliorer" : m.score >= 35 ? "Fragile" : "Très fragile";
  const secteurs = Object.values(m.secteurs).sort((a, b) => b.poids - a.poids);
  return `
    <div class="carte" style="text-align:center">
      <div class="gris">Note de ton portefeuille</div>
      <div style="display:flex;justify-content:center;margin:6px 0">${anneauNote(m.score)}</div>
      <div style="font-size:20px;font-weight:800">${mot}</div>
      <div class="grille3" style="margin-top:14px;grid-template-columns:repeat(2,1fr)">
        <div class="case"><div class="gris">Valeur au dernier cours</div><div class="val" style="font-size:16px">${fcfa(m.total)}</div></div>
        <div class="case"><div class="gris">Gain ou perte</div><div class="val ${pv >= 0 ? "haut" : "bas"}" style="font-size:16px">${pv >= 0 ? "+" : "−"}${fcfa(Math.abs(pv))}</div></div>
        <div class="case"><div class="gris">Dividendes par an</div><div class="val" style="font-size:16px">${fcfa(m.revenu)}</div></div>
        <div class="case"><div class="gris">Rendement</div><div class="val" style="font-size:16px">${nb(m.rdt * 100, 1)} %</div></div>
      </div>
      <div class="gris" style="margin-top:10px;text-align:left">La note compte la qualité des actions (${Math.round(m.scores.qualite)}/40), la répartition (${Math.round(m.scores.repartition)}/30), les dividendes (${Math.round(m.scores.revenu)}/15) et la solidité des entreprises (${Math.round(m.scores.solidite)}/15).</div>
    </div>

    ${r.problemes.length ? `<div class="carte"><h3>Ce qui ne va pas</h3>${r.problemes.map((p) => `<div class="probleme g${p.grav}"><span>${p.grav === 3 ? "🔴" : p.grav === 2 ? "🟠" : "🟡"}</span><div><b>${esc(p.titre)}</b><div class="gris">${esc(p.texte)}</div></div></div>`).join("")}</div>` : ""}
    ${r.forces.length ? `<div class="carte"><h3>Ce qui va bien</h3>${r.forces.map((f) => `<div class="raison r-plus"><b>+</b><span>${esc(f)}</span></div>`).join("")}</div>` : ""}

    <div class="carte"><h3>Répartition par secteur</h3>
      ${secteurs.map((g) => `<div class="cause" style="grid-template-columns:130px 1fr 48px"><span>${g.ic} ${esc(g.nom)}</span><div class="jauge"><span style="width:${g.poids * 100}%;background:${g.poids > LIMITE_SECTEUR ? "var(--rouge)" : "var(--bleu)"}"></span></div><b style="text-align:right">${nb(g.poids * 100, 0)} %</b></div>`).join("")}
      <div class="gris">Repère des gérants : 30 % au plus par secteur, 10 % au plus par action.</div>
    </div>

    ${r.plan.length ? `<div class="carte"><h3>Ton plan en ${r.plan.length} temps</h3>
      ${r.plan.map((p, i) => `<div class="etape-plan"><span class="num">${i + 1}</span><div><div class="gris">${esc(p.quand)}</div><b>${esc(p.titre)}</b><div style="font-size:14px;margin-top:2px">${esc(p.texte)}</div></div></div>`).join("")}
      ${r.garder.length ? `<div class="gris" style="margin-top:8px">À garder : ${esc(r.garder.join(", "))}.</div>` : ""}
      <div class="apres"><div><div class="gris">Après le plan</div><b>${m.score} → ${r.mApres.score}/100</b></div><div><div class="gris">Dividendes</div><b>${nb(m.rdt * 100, 1)} → ${nb(r.mApres.rdt * 100, 1)} %</b></div></div>
    </div>` : ""}

    <div class="carte"><h3>Comment je raisonne</h3><div class="gris" style="line-height:1.6">
      Comme un gérant de portefeuille : 1) des actions de qualité (les étoiles, testées sur 10 ans) ; 2) aucune action au-dessus de 10 % et aucun secteur au-dessus de 30 % ; 3) des dividendes réguliers ; 4) des entreprises solides d'après leurs bilans ; 5) changer petit à petit, à dates fixes, en limitant les frais (environ ${nb(tauxOrdre() * 100, 1)} % par ordre). Jamais de vente dans la panique : on décide à l'avance.</div></div>

    <button class="bouton" data-denregistrer>Enregistrer ces lignes dans Mes actions</button>
    <button class="bouton second" data-dmodifier style="margin-top:10px">Corriger les lignes</button>
    <button class="bouton second" data-drecommencer style="margin-top:10px">Nouvelle capture</button>
    <p class="gris" style="text-align:center">Diagnostic éducatif calculé sur ton téléphone avec les données du ${dateFr(D.date_cours)}. Ce n'est pas un conseil en investissement : la décision t'appartient.</p>`;
}

function rendreDiag() { if (ecran === "portefeuille" && vuePf === "diag") rendreSansSaut(); }

// ---------- 5. interactions
document.addEventListener("change", async (ev) => {
  const t = ev.target;
  if (t.id === "diagPhoto" && t.files && t.files[0]) return lireImage(t.files[0]);
  if (t.dataset.dchamp) {
    const l = diag.lignes[+t.dataset.i];
    l[t.dataset.dchamp] = t.dataset.dchamp === "s" ? t.value : (t.value === "" ? null : +t.value);
    l.doute = [];
    ecrire("diag", diag.lignes);
    t.closest(".dl").classList.remove("doute");
  }
});
document.addEventListener("click", (ev) => {
  const t = ev.target.closest("button");
  if (!t || !D) return;
  const d = t.dataset;
  if (d.dmes !== undefined) { diag.lignes = lire("portefeuille", []).map((p) => ({ s: p.s, qte: p.qte, cmp: p.prix, doute: [] })); diag.etape = "verif"; diag.message = ""; diag.image = null; return rendreDiag(); }
  if (d.dmain !== undefined) { diag.lignes = [{ s: D.portefeuilles.lt[0], qte: null, cmp: null, doute: [] }]; diag.etape = "verif"; diag.message = ""; diag.image = null; return rendreDiag(); }
  if (d.dvoir !== undefined) { diag.etape = "resultat"; return rendreDiag(); }
  if (d.dajout !== undefined) { diag.lignes.push({ s: D.portefeuilles.lt[0], qte: null, cmp: null, doute: [] }); return rendreDiag(); }
  if (d.dsuppr !== undefined) { diag.lignes.splice(+d.dsuppr, 1); ecrire("diag", diag.lignes); return rendreDiag(); }
  if (d.dlancer !== undefined) {
    const ok = diag.lignes.filter((l) => l.s && l.qte > 0);
    if (!ok.length) { diag.message = "Indique au moins une action avec sa quantité."; return rendreDiag(); }
    diag.lignes = ok.map((l) => ({ ...l, cmp: l.cmp || (action(l.s) || {}).cours || null }));
    ecrire("diag", diag.lignes); diag.etape = "resultat"; vibre(12); rendreDiag(); return window.scrollTo({ top: 0, behavior: "smooth" });
  }
  if (d.dmodifier !== undefined) { diag.etape = "verif"; diag.message = ""; return rendreDiag(); }
  if (d.drecommencer !== undefined) { diag.etape = "envoi"; diag.image = null; diag.message = ""; return rendreDiag(); }
  if (d.denregistrer !== undefined) {
    ecrire("portefeuille", diag.lignes.filter((l) => l.s && l.qte > 0).map((l) => ({ s: l.s, qte: l.qte, prix: Math.round(l.cmp || (action(l.s) || {}).cours || 0) })));
    vibre(12); toast("Enregistré dans Mes actions : tu recevras les alertes");
  }
});
