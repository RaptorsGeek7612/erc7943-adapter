/* eslint-disable no-console */
// Contrôle de la couverture de l'adaptateur, lu dans coverage.json (produit par `pnpm run coverage:adapter`).
// Sans dépendance. Code retour 1 si un maximum de trous est dépassé ou si le rapport est inutilisable.
//
// Maximum de trous admis. Un nombre de trous ne se dilue pas quand le code grandit, contrairement à un
// pourcentage. Ne pas augmenter ces nombres pour faire passer le contrôle : écrire le test manquant.
//
// Les trous admis, tous testés dans Foundry contre le mock :
//  - forcedTransfer qui renvoie false (1 branche) : impossible avec T-REX, qui revert toujours.
//  - compliance sans code (1 branche, 1 instruction) : impossible avec T-REX, setCompliance appelle
//    bindToken et échouerait.
//  - compliance qui échoue (1 ligne, 1 instruction) : possible avec une compliance sur mesure, mais
//    aucun contrat du dépôt ne permet de le provoquer simplement.
const MAX_UNCOVERED = {
  lines: 1,
  statements: 2,
  branches: 2,
  functions: 0,
};

const fs = require('fs');
const path = require('path');

const REPORT = path.join(__dirname, '..', 'coverage.json');
const ADAPTER = 'contracts/adapters/ERC7943Adapter.sol';

function fail(message) {
  console.error(`ECHEC couverture de l'adaptateur : ${message}`);
  process.exit(1);
}

if (!fs.existsSync(REPORT)) {
  fail(`${REPORT} est absent. Lancer \`pnpm run coverage:adapter\`, qui produit le rapport avant ce contrôle.`);
}

let report;
try {
  report = JSON.parse(fs.readFileSync(REPORT, 'utf8'));
} catch (error) {
  fail(`${REPORT} est illisible (${error.message}).`);
}

const key = Object.keys(report).find((file) => file.replace(/\\/g, '/').endsWith(ADAPTER));
if (!key) {
  fail(`${ADAPTER} n'est pas dans le rapport : un rapport sans l'adaptateur ne prouve rien.`);
}

const file = report[key];
for (const field of ['l', 's', 'b', 'f', 'branchMap', 'statementMap']) {
  if (!file[field] || typeof file[field] !== 'object') {
    fail(`le rapport n'a pas le champ « ${field} » pour ${ADAPTER}.`);
  }
}

// Chaque `||` ou `?:` donne une branche par côté : on compte les valeurs, pas les lignes.
const branchHits = [];
for (const [id, hits] of Object.entries(file.b)) {
  const line = file.branchMap[id] && file.branchMap[id].line;
  hits.forEach((count, side) => branchHits.push({ id, side, line, count }));
}

const measures = [
  {
    name: 'lignes',
    key: 'lines',
    total: Object.keys(file.l).length,
    missed: Object.entries(file.l).filter(([, count]) => count === 0).map(([line]) => `ligne ${line}`),
  },
  {
    name: 'instructions',
    key: 'statements',
    total: Object.keys(file.s).length,
    missed: Object.entries(file.s)
      .filter(([, count]) => count === 0)
      .map(([id]) => {
        const start = file.statementMap[id] && file.statementMap[id].start;
        return `ligne ${start ? start.line : '?'}`;
      }),
  },
  {
    name: 'branches',
    key: 'branches',
    total: branchHits.length,
    missed: branchHits
      .filter(({ count }) => count === 0)
      .map(({ line, side }) => `ligne ${line}, côté ${side === 0 ? 'vrai' : 'faux'}`),
  },
  {
    name: 'fonctions',
    key: 'functions',
    total: Object.keys(file.f).length,
    missed: Object.entries(file.f)
      .filter(([, count]) => count === 0)
      .map(([id]) => {
        const fn = file.fnMap && file.fnMap[id];
        return fn ? `fonction ${fn.name} (ligne ${fn.line})` : `fonction ${id}`;
      }),
  },
];

console.log(`\nCouverture de ${ADAPTER} (tests contre un vrai token T-REX)`);
const empty = measures.filter(({ total }) => total === 0).map(({ name }) => name);
if (empty.length > 0) {
  fail(`aucune mesure pour : ${empty.join(', ')}. Un rapport vide ne prouve rien.`);
}

let exceeded = false;
for (const { name, key: maxKey, total, missed } of measures) {
  const max = MAX_UNCOVERED[maxKey];
  const status = missed.length > max ? 'DEPASSE' : 'ok';
  console.log(`  ${name} : ${total - missed.length}/${total} ; non couvert(es) ${missed.length}, maximum admis ${max} : ${status}`);
  missed.forEach((item) => console.log(`      non couvert : ${item}`));
  if (missed.length > max) exceeded = true;
}

if (exceeded) {
  fail(
    'un maximum de trous admis est dépassé. Écrire le test qui couvre le code ajouté ; ne pas augmenter les maximums.',
  );
}
console.log('Couverture de l\'adaptateur : dans les maximums admis.');
