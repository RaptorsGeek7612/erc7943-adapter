# Audit automatisé — ERC7943Adapter

**Ce document n'est pas un audit professionnel independant.** Il rend
compte d'une chaine d'outils d'analyse automatisee (statique, fuzzing) et
de sa triage manuelle. Aucun cabinet d'audit externe n'a revu ce code.
**Ne pas deployer sur mainnet avec des actifs reels sur la seule base de ce
document** — voir [docs/guide-institutions.md](../docs/guide-institutions.md#5-etat-du-brouillon-erc7943-et-surface-de-risque).

Perimetre : `contracts/adapters/ERC7943Adapter.sol` et `IERC7943.sol`.
La suite T-REX vendorisee (`contracts/` hors `adapters/`)
n'est pas dans le perimetre — c'est le code de reference Tokeny, deja
audite separement (voir `backend/README.TREX.md`).

Date : 2026-09-19. Commit : voir `git log -1 -- contracts/adapters/`.

Mise a jour : 2026-12-13 (T2 : controle de l'appelant sur les ecritures, voir le finding 6).

Mise a jour : 2026-12-15 (T3 : version finale d'ERC-7943, voir le finding 7). Slither et le
fuzzing Foundry ont ete relances sur ce code. **Aderyn, Semgrep et `forge lint` ne l'ont pas
ete** : leurs resultats ci-dessous datent de la version du 2026-09-19. Les extraits de code
des findings 1 a 5 montrent aussi l'interface de l'epoque, avec `tokenId`.

Mise a jour : 2026-12-15 (T4 : couverture de l'adaptateur mesuree et controlee en CI, voir
« Couverture »). Deux tests ajoutes : 33 tests contre le vrai token. Aucun changement du contrat.

## Outils executes

| Outil | Type | Resultat |
|---|---|---|
| [Slither](https://github.com/crytic/slither) 0.11.x | Analyse statique (AST, Python) | 4 findings → 2 corriges, 2 acceptes |
| [Aderyn](https://github.com/Cyfrin/aderyn) 0.6.8 | Analyse statique (AST, Rust) | 2 findings → 2 corriges |
| [Semgrep](https://semgrep.dev) `p/smart-contracts` | Pattern-matching (post-mortems DeFi) | 0 finding de securite, 3 notes de gas |
| `forge lint` (Foundry) | Analyse statique (style/securite) | 0 a `high`/`med`, 7 notes de style |
| Foundry fuzzing (natif) | Property-based testing | 9 proprietes, 256 runs chacune, 0 echec |
| Certora, Halmos, Gambit | Formel / symbolique / mutation | Non executes — voir §Limites |

## Findings reels, corriges

### 1. Retour de `forcedTransfer` non verifie (Slither `unused-return`)

**Avant** :
```solidity
token.forcedTransfer(from, to, amount);
emit ForcedTransfer(from, to, 0, amount);
```

`IERC3643Minimal.forcedTransfer` declare `returns (bool)`. T-REX
(`Token.sol`) ne renvoie jamais `false` — il revert sur tout echec — mais
l'adaptateur cible generiquement l'interface `IERC3643Minimal`, pas
specifiquement T-REX. Un autre token ERC-3643 conforme a l'interface mais
utilisant un pattern retour-false-sans-revert (a la ERC-20 historique type
USDT) aurait fait emettre `ForcedTransfer` **alors que le transfert avait
echoue** — exactement le "echec silencieux" que l'adaptateur s'interdit
explicitement ailleurs (role d'agent, voir le commentaire de conception du
contrat).

**Apres** :
```solidity
if (!token.forcedTransfer(from, to, amount)) revert ForcedTransferFailed();
emit ForcedTransfer(from, to, 0, amount);
```

Couvert par un test de fuzzing dedie
(`testFuzz_forcedTransfer_revertsWhenUnderlyingReturnsFalse`, 256 runs).

### 2. Erreur `AdapterIsNotAgent` declaree mais jamais levee (Aderyn `L-1`)

Code mort : le controle d'acces reel se fait naturellement quand
l'adaptateur appelle `token.freezePartialTokens`/`forcedTransfer`, qui
revert eux-memes via le modifier `onlyAgent` du token si le role manque.
Cette erreur locale n'etait jamais utilisee. Supprimee. Depuis T2 (13/12/2026), l'adaptateur verifie aussi l'appelant et leve sa propre erreur `CallerNotTokenAgent` : voir le finding 6.

### 3. `getFrozenTokens` visibilite `public` au lieu d'`external` (Aderyn `L-2`)

Jamais appelee en interne par l'adaptateur (contrairement a `canSend` et
`canReceive`, utilisees par `canTransfer`). Passee en `external` — cout de
calldata legerement reduit, aucun changement de comportement.

### 4. Statement mort `amount;` (Slither `redundant-statements`)

Ligne laissee dans `canReceive` pour reference le parametre `amount`
inutilise. Solidity ne genere pas d'avertissement pour un parametre
externe non utilise (contrairement a une variable locale) : le statement
etait purement cosmetique. Retire ; le parametre est maintenant anonyme
(`uint256 /* amount */`), avec un commentaire expliquant pourquoi il reste
dans la signature (conformite ERC-7943) sans etre utilise.

### 5. `require` avec chaine plutot qu'erreur personnalisee (`forge lint` `custom-errors`)

Ajoute en corrigeant le finding n1 avec un `require(..., "string")`. Le
reste du contrat utilise deja des erreurs personnalisees
(`UnsupportedTokenId`) ; corrige par coherence et pour le gas (`revert
ForcedTransferFailed()`).

### 6. Ecritures ouvertes a tout appelant (revue manuelle, corrige le 13/12/2026)

**Avant** : `setFrozenTokens` et `forcedTransfer` ne verifiaient pas qui
les appelait. Des que l'adaptateur recevait le role d'agent sur le token,
n'importe quelle adresse pouvait, a travers lui, geler des jetons ou
forcer un transfert : le token ne voit que l'adaptateur comme appelant.

**Apres** : un modificateur `onlyTokenAgent` exige que l'appelant soit
lui-meme agent du token (`token.isAgent(msg.sender)`), sinon
`CallerNotTokenAgent(appelant)`. La liste des agents du token reste la
seule source de verite : retirer un agent sur le token lui coupe aussitot
l'adaptateur.

Couvert par 4 tests contre un vrai token T-REX (tiers refuse sur chaque
ecriture, proprietaire non agent refuse, agent retire refuse) et par un
test de fuzzing (`testFuzz_writes_revertForNonAgentCaller`, 256 runs).
Chacun de ces tests echoue sur l'ancien code.

### 7. `canSend` plus strict que le token (revue manuelle, corrige le 15/12/2026)

**Avant** : `canSend` exigeait une identite verifiee de l'expediteur. Or
`Token.transfer` ne verifie que le destinataire : un porteur dont
l'identite n'est plus valide pouvait transferer alors que l'adaptateur
repondait `false`.

**Apres** : `canSend` ne regarde que le gel total de l'adresse. Le meme
changement a aligne l'adaptateur sur le texte final : `canSend` et
`canReceive` ne dependent plus ni de la pause ni du montant, un transfert
force vers un destinataire gele est refuse, et `Frozen` est publie avant le
transfert quand il entame des jetons geles.

Couvert par un test qui compare, sur neuf scenarios, la reponse de
`canTransfer` et le comportement du vrai token.

## Findings acceptes (documentes, non corriges)

### Reentrancy-events (Slither, 3 fonctions)

`forcedTransfer`, `setFrozenTokens` et la fonction interne
`_unfreezeBeforeForcedTransfer` emettent un evenement **apres** un
appel externe au token. Slither le signale par principe (un ordre
d'evenements pourrait etre perturbe par une reentrance). Accepte parce
que :

- L'adaptateur ne detient **aucun etat mutable** (seul `token` est
  immutable) : il n'y a rien a corrompre par reentrance cote adaptateur.
- Le controle d'acces passe **avant** tout appel externe qui ecrit :
  `onlyTokenAgent` lit `token.isAgent(msg.sender)`, un appel `view`
  (STATICCALL, aucune ecriture possible), puis le token verifie a son
  tour, a chaque appel entrant, que l'adaptateur porte le role d'agent.
- `token` est immutable : il ne peut pas etre remplace apres deploiement
  par une adresse malveillante. Si le token sous-jacent lui-meme est
  compromis, c'est une rupture de confiance qui prexiste a l'adaptateur
  (meme risque que d'utiliser directement ce token sans passer par
  l'adaptateur).
- Les quatre `emit` concernes sont exemptes un par un dans le code
  (`// slither-disable-next-line reentrancy-events` juste avant chaque
  `emit`). Une nouvelle instance dans une autre fonction fera de nouveau
  echouer le job Slither. Attention : Slither regroupe les evenements
  d'une meme fonction en un seul resultat, donc un nouvel appel externe
  ou un nouvel `emit` ajoute dans l'une de ces trois fonctions serait
  masque par l'exemption : toute modification de ces fonctions doit etre
  relue a la main au regard de ce finding.

### Erreurs `ERC7943Cannot*` declarees mais non levees (Aderyn `L-1`, 3 instances restantes)

`IERC7943.sol` declare quatre erreurs. `ERC7943CannotReceive` est levee
depuis T3 par `forcedTransfer`. Les trois autres (`ERC7943CannotSend`,
`ERC7943CannotTransfer`, `ERC7943InsufficientUnfrozenBalance`) ne le sont
jamais : les lectures **renvoient** `false`/`true`, comme la norme l'exige,
et les transferts ordinaires passent par le token, qui a ses propres
messages. Ces erreurs restent declarees parce qu'elles font partie de
l'interface finale d'ERC-7943.

### Notes de style `forge lint` (7 instances, severite `note`)

- `screaming-snake-case-immutable` sur `token` : conserve en minuscule,
  deja utilise comme nom d'API public dans le frontend et les tests
  (`adapter.token()`). Renommer casserait la coherence pour un gain de
  style seul.
- `multi-contract-file` (x4) : les interfaces minimales
  (`IERC3643Minimal`, `IIdentityRegistryMinimal`, `IComplianceMinimal`,
  et `IERC165`, placee dans `IERC7943.sol` depuis T3) sont
  **deliberement** colocalisees dans les deux fichiers de l'adaptateur — c'est la raison d'etre du "sans dependance
  externe, deux fichiers" documentee des l'en-tete du contrat. Les
  separer contredirait ce choix de conception explicite.

## Layer 2 — Fuzzing (Foundry)

`test/foundry/ERC7943Adapter.fuzz.t.sol` (mock `IERC3643Minimal`
controlable, `test/foundry/mocks/MockERC3643.sol`) — complement aux 33
tests deterministes de `test/adapters/erc7943.test.ts` (qui restent la
reference, executes contre un **vrai** token T-REX). Le fuzzing explore
des combinaisons de valeurs (bornes de `uint256`, sequences aleatoires)
qu'une fixture fixe ne couvre pas :

| Propriete testee | Runs | Resultat |
|---|---|---|
| `canTransfer` ne sous-flow jamais et reflete la part libre (`balance`/`frozen` a n'importe quelle valeur) | 256 | ✅ |
| `canTransfer` renvoie toujours `false` sur pause, gel total, destinataire non verifie ou refus de la compliance | 256 | ✅ |
| `setFrozenTokens` traduit toute paire (current, target) en delta exact | 256 | ✅ |
| `setFrozenTokens` ne produit aucun effet si la cible est deja atteinte | 256 | ✅ |
| Les lectures renvoient `false` sans revert si le registre ou la compliance echoue ou n'a pas de code | 256 | ✅ |
| Un transfert force degele exactement la part necessaire | 256 | ✅ |
| `getFrozenTokens` renvoie le solde entier si l'adresse est totalement gelee | 256 | ✅ |
| `forcedTransfer` revert si le token sous-jacent renvoie `false` (regression du finding n1) | 256 | ✅ |
| Seul un agent du token peut ecrire : tout autre appelant revert avec `CallerNotTokenAgent` sur `setFrozenTokens` et `forcedTransfer` | 256 | ✅ |

```bash
forge test --match-path "test/foundry/*"
```

## Couverture

`pnpm run coverage:adapter` mesure `contracts/adapters/` seul, avec les 33 tests
contre le vrai token T-REX, puis `scripts/check-adapter-coverage.js` compare le
rapport a un nombre maximal de trous admis (lignes, instructions, branches,
fonctions). La CI echoue si ce nombre est depasse.

Mesure du 2026-12-15 : 50 lignes sur 51, 55 instructions sur 57, 46 branches
sur 48, 13 fonctions sur 13.

Trous admis, tous testes dans Foundry contre le mock :

- `forcedTransfer` dont le token renvoie `false` (1 branche) : impossible avec
  T-REX, qui revert toujours.
- Compliance sans code (1 branche, 1 instruction) : impossible avec T-REX,
  `setCompliance` appelle `bindToken` et echouerait.
- Compliance qui echoue (1 ligne, 1 instruction) : possible avec une compliance
  sur mesure, mais aucun contrat du depot ne permet de le provoquer simplement.

Le controle compte les trous, il ne verifie pas lesquels : en combler un et en
ouvrir un autre passerait. La liste des trous s'affiche dans le journal de la CI.

Ce que la couverture ne prouve pas : qu'une ligne soit executee ne dit pas que
le test verifie le bon resultat. Un test faux couvre autant qu'un test juste.
Pour cette raison, dix modifications volontairement fautives du contrat ont
aussi ete essayees a la main lors de T3 : les tests les ont toutes detectees.
Ce controle-la n'est pas dans la CI.

Foundry compte autrement (mock, autre instrumentation) : ne pas comparer ses
pourcentages a ceux de Hardhat, ni les additionner.

## Limites de cet audit

- **Pas d'audit professionnel independant.** Cette chaine d'outils est un
  filet mecanique, pas un remplacement pour une revue manuelle
  ligne-par-ligne par un cabinet specialise — c'est explicitement la
  position de la methodologie suivie ici (voir le skill
  `solidity-security-audit`).
- **Certora (verification formelle) non execute** : necessite une cle
  `CERTORAKEY` (licence Certora) non disponible dans cet environnement.
- **Halmos (execution symbolique) non execute** : la logique de
  l'adaptateur (arithmetique lineaire simple, pas de multiplication/
  division sur des symboliques) se prete bien a Halmos, mais n'a pas ete
  mise en place dans cette passe — le fuzzing Foundry ci-dessus couvre
  deja les memes proprietes de maniere probabiliste plutot
  qu'exhaustive.
- **Gambit (mutation testing) non execute** : couteux (recompilation +
  suite complete par mutant), recommande une fois avant remise a un
  auditeur externe plutot qu'a chaque commit — pas execute dans cette
  passe faute de temps disponible.
- **La suite T-REX vendorisee est hors perimetre.** Son propre audit
  (Hacken, voir `backend/README.TREX.md`) date de la version 4.x du
  depot Tokeny ; toute modification locale de ces fichiers sortirait du
  perimetre couvert par cet audit-la.
- **Gel superieur au solde impossible.** ERC-7943 l'exige, T-REX le refuse :
  l'adaptateur repond a l'identifiant `0x3edbb4c4`, mais ne peut pas tenir
  cette exigence (voir README, « Divergences et limites »).
- **Reponses mal formees non absorbees.** Un registre ou une compliance qui
  repond par des donnees illisibles fait echouer la lecture, alors que la
  norme interdit aux lectures de revert. Le token serait lui aussi bloque
  dans ce cas.
- **Restrictions par agent de T-REX non refletees.** `onlyTokenAgent`
  s'appuie sur `isAgent`, qui dit seulement si une adresse est agent.
  Selon la version de T-REX, un token peut restreindre ce que chaque
  agent a le droit de faire ; a travers l'adaptateur, tout agent obtient
  le gel et le transfert force. A verifier sur la version deployee avant
  tout usage reel.

## Recommandation

Avant tout deploiement mainnet avec des actifs reels : commanditer un
audit professionnel independant (voir
[guide institutions §5](../docs/guide-institutions.md#5-etat-du-brouillon-erc7943-et-surface-de-risque)).
Cette passe automatisee reduit le risque de bugs triviaux avant cet audit,
elle ne s'y substitue pas.
