# ERC-7943 Adapter for ERC-3643 (backend)

Depot : [github.com/RaptorsGeek7612/erc7943-adapter](https://github.com/RaptorsGeek7612/erc7943-adapter)

Expose un token ERC-3643 existant a travers l'interface ERC-7943 (uRWA), sans le redeployer.
**Adaptateur ERC-7943 pour ERC-3643, limites documentees** : voir plus bas ce que
T-REX ne permet pas de traduire.

Ce dossier **est** un clone vendorise de [T-REX](https://github.com/TokenySolutions/T-REX)
(l'implementation de reference ERC-3643), avec l'adaptateur ajoute dans
`contracts/adapters/` et teste dans `test/adapters/` contre un **vrai** token
T-REX deploye via les fixtures existantes de ce depot (`test/fixtures/`).
Le README original de T-REX reste disponible dans [README.TREX.md](./README.TREX.md).

## Pourquoi un adaptateur

ERC-7943 est un denominateur commun destine aux **consommateurs** : un pool AMM, un protocole de pret ou un agregateur veulent poser une question de conformite sans connaitre l'implementation sous-jacente. Le standard ne prescrit ni identite, ni roles, ni modele de conformite.

Un token ERC-3643 en production ne sera pas redeploye pour gagner une interface. L'adaptateur se place a cote, traduit les questions, et ne detient rien.

## Version de la norme

**ERC-7943 est au statut Final.** L'adaptateur suit l'interface des jetons fongibles
(`IERC7943Fungible`, identifiant `0x3edbb4c4`), sans `tokenId`. Les noms ont change
pendant la redaction de la norme :

| Version initiale | Version finale |
|---|---|
| `forceTransfer` | `forcedTransfer` |
| `isTransferAllowed` | `canTransfer` |
| `isUserAllowed` | `canSend` / `canReceive` |
| `setFrozen` / `getFrozen` | `setFrozenTokens` / `getFrozenTokens` |

Toute l'interface est dans `IERC7943.sol`. Texte de la norme : https://eips.ethereum.org/EIPS/eip-7943

**La demo en ligne et l'adaptateur deploye sur Sepolia gardent l'ancienne interface**
(`0x5abd1f73`, avec `tokenId`) jusqu'au prochain deploiement. Le code de ce dossier
est donc en avance sur eux.

## Ce qui marche sans rien accorder

Les fonctions de **lecture** sont entierement deleguees au token, a son registre d'identites et a sa compliance. Aucun etat duplique, donc aucune divergence possible.

| ERC-7943 | Traduction ERC-3643 |
|---|---|
| `canSend(account)` | `isFrozen` |
| `canReceive(account)` | `isFrozen`, `isVerified` |
| `canTransfer(from, to, amount)` | les deux ci-dessus + pause, part non gelee, `compliance.canTransfer` |
| `getFrozenTokens(account)` | `getFrozenTokens`, ou le solde entier si l'adresse est totalement gelee |

**`canTransfer` ne dit pas si le solde suffit.** La norme l'interdit : sans jetons geles,
un montant superieur au solde recoit `true`, et c'est le token qui refuse ensuite. Un
integrateur doit donc lire aussi `balanceOf`.

Si le registre d'identites ou la compliance echoue, les lectures repondent `false` au
lieu de revert. Elles echouent quand meme si le token lui-meme echoue, ou si une
reponse est mal formee.

## Ce qui exige le role d'agent

`forcedTransfer` et `setFrozenTokens` necessitent que **cet adaptateur porte le role d'agent sur le token**, et que **l'appelant soit lui-meme agent du token**. Tant que le role n'est pas accorde, les ecritures revert — volontairement.

L'adaptateur n'ajoute **pas** sa propre couche de roles.

`forcedTransfer` fonctionne aussi pendant une pause, refuse un destinataire gele ou non
verifie (`ERC7943CannotReceive`), et publie `Frozen` avant le transfert s'il doit
entamer des jetons geles.

## Divergences et limites

1. **On ne peut pas geler plus que le solde.** La norme l'exige, T-REX le refuse (`Amount exceeds available balance`). L'adaptateur ne le contourne pas : il faudrait tenir une seconde comptabilite.
2. **`setFrozenTokens` ecrase**, alors qu'ERC-3643 gele et degele de facon incrementale. L'adaptateur calcule le delta.
3. **Le gel total d'une adresse n'existe pas dans ERC-7943.** `getFrozenTokens` renvoie le solde entier quand l'adresse est integralement gelee, et `setFrozenTokens` y est refuse (`AccountFullyFrozen`).
4. **`canSend` ne verifie pas l'identite de l'expediteur**, parce que T-REX ne la verifie pas non plus lors d'un transfert : l'adaptateur repond ce que le token fait reellement.
5. **Un gel ou un transfert force fait directement sur le token** n'emet pas les evenements de l'adaptateur. Pour un historique complet, suivre aussi ceux du token.
6. **`canTransfer` ne regarde pas les autorisations `approve`.** Pour un `transferFrom`, lire aussi `allowance` sur le token.
7. **`setFrozenTokens` remplace la valeur en place.** Si deux agents agissent en meme temps, la derniere transaction l'emporte : relire `getFrozenTokens` avant d'ecrire.

## Versions de compilateur

Ce depot melange deux versions de Solidity, configurees dans `hardhat.config.ts` via `solidity.compilers` :

| Chemin | Version | Raison |
|---|---|---|
| `contracts/**` (T-REX vendorise) | `0.8.17` | Figee par l'amont, ne pas toucher. |
| `contracts/adapters/**` | `0.8.35` | Version demandee pour ce projet. |

Hardhat selectionne le compilateur par fichier selon le pragma déclaré ; les
deux coexistent sans conflit.

## Installation

```bash
pnpm install --ignore-scripts
pnpm exec hardhat compile
pnpm run test:adapter
```

`pnpm run test` execute toute la suite T-REX (plus lent) ; `pnpm run test:adapter`
cible uniquement `test/adapters/erc7943.test.ts`.

La couverture de l'adaptateur seul, mesuree par ces tests contre le vrai token,
se controle avec :

```bash
pnpm run coverage:adapter
```

La commande echoue si le nombre de lignes, instructions, branches ou fonctions
non couvertes depasse le maximum admis, ecrit en tete de
`scripts/check-adapter-coverage.js` (chaque trou admis y est explique). La CI
l'execute a chaque PR qui touche `backend/`. Chiffres et limites : voir
« Couverture » dans [AUDIT.md](./AUDIT.md).

## Deploiement sur Sepolia

```bash
cp .env.example .env   # renseigner DEPLOYER_PRIVATE_KEY (voir .env.example)
pnpm exec hardhat run scripts/deploy-sepolia.ts --network sepolia
```

Le script `scripts/deploy-sepolia.ts` deploie une suite T-REX minimale (un seul
compte cumule emetteur/agent) puis l'adaptateur par-dessus, et ecrit les
adresses dans `deployments/<network>.json`. Aucun topic de claim n'est
configure : `IdentityRegistry.isVerified` renvoie donc `true` des qu'une
identite est enregistree (voir `IdentityRegistry.sol:176`).

Le nonce est gere manuellement dans le script (une lecture au demarrage, puis
un compteur local) : le RPC public par defaut
(`ethereum-sepolia-rpc.publicnode.com`) repartit les requetes sur plusieurs
noeuds sans session collante, et des lectures repetees de
`eth_getTransactionCount("pending")` peuvent atterrir sur des noeuds pas
encore synchronises entre eux, provoquant des collisions de nonce
(`replacement transaction underpriced`).

Deploiement de reference (2026-09-19), **code source verifie sur Etherscan** :

| Contrat | Adresse |
|---|---|
| Adaptateur ERC-7943 | [`0x6D2063A5a570fEEd7ef9abC301B8f3274Eef9052`](https://sepolia.etherscan.io/address/0x6D2063A5a570fEEd7ef9abC301B8f3274Eef9052#code) |
| Token ERC-3643 (T-REX Sepolia Demo, `TREXD`, proxy) | [`0xe43ca4B4100f82DB567BBb771C5DD70f4150d7c1`](https://sepolia.etherscan.io/address/0xe43ca4B4100f82DB567BBb771C5DD70f4150d7c1#code) |

### Verifier le code source

```bash
pnpm exec hardhat verify --network sepolia <adresse-adaptateur> <adresse-token>

pnpm exec hardhat verify --network sepolia \
  --contract "contracts/proxy/TokenProxy.sol:TokenProxy" \
  <adresse-token> \
  <trexImplementationAuthority> <identityRegistry> <defaultCompliance> \
  "T-REX Sepolia Demo" "TREXD" "0" <tokenOID>
```

Le token deploye est un `TokenProxy` (voir `contracts/proxy/TokenProxy.sol`), pas
directement un `Token` : `--contract` force le bon contrat, sinon la
detection automatique se trompe sur le bytecode. Les adresses des arguments
du constructeur sont dans `deployments/sepolia.json`.

Deux pieges rencontres lors de la mise en place, corriges dans ce depot :

- **`@nomiclabs/hardhat-etherscan`** (embarque par `hardhat-toolbox`) est
  deprecie, fige sur l'API Etherscan V1 (desormais refusee) et sur un domaine
  DNS mort (`solc-bin.ethereum.org`). Remplace par
  `@nomicfoundation/hardhat-verify`, avec `hardhat-toolbox` demonte en
  imports individuels dans `hardhat.config.ts` (les deux plugins definissent
  une tache `verify` incompatible s'ils sont charges ensemble).
- L'objet `etherscan.apiKey` par reseau (`{ sepolia: "..." }`) declenche le
  mode V1 deprecie cote plugin : sur l'API V2, `apiKey` doit etre une seule
  chaine, valable sur toutes les chaines.

Le detail complet (registres, compliance, autorites) est dans
[`deployments/sepolia.json`](./deployments/sepolia.json). Pour tester depuis
le frontend, colle l'adresse de l'adaptateur dans la console (ou renseigne
`NEXT_PUBLIC_DEFAULT_ADAPTER_ADDRESS` dans `frontend/.env.local`).

## interfaceId

Le contrat calcule `type(IERC7943Fungible).interfaceId` a partir de l'interface
declaree dans `IERC7943.sol`. Un test le compare a la valeur publiee par la norme :

```
0x3edbb4c4
```

Si ce test echoue, les signatures de `IERC7943.sol` sont fausses : c'est
l'interface qu'il faut corriger, pas le test.

Repondre `true` a cet identifiant veut dire que les fonctions existent, pas que
toutes les exigences de la norme sont tenues : voir « Divergences et limites ».

## Etat

- **Compile** avec solc 0.8.35 (adaptateur) contre le vrai depot T-REX en solc 0.8.17.
- **33 tests passent** contre un vrai token T-REX, pas une doublure.
- **9 proprietes de fuzzing passent** (256 runs chacune) contre un mock
  controlable — voir `test/foundry/`.
- Couvert : lecture deleguee, pause, gel total et partiel, refus d'ecriture sans
  le role d'agent ou par un tiers, transfert force et ordre des evenements,
  traduction de `setFrozenTokens` dans les deux sens et sans changement, registre
  ou compliance en panne, accord entre `canTransfer` et le token, introspection.
- Non couvert : le comportement face a un token ERC-3643 d'une autre version que
  celle du depot canonique.
- **Audit automatise realise** (Slither, Aderyn, Semgrep, forge lint, fuzzing) —
  voir [AUDIT.md](./AUDIT.md). **Toujours pas d'audit professionnel independant** :
  ne pas deployer sur mainnet avec des actifs reels sans en commanditer un.

## Licence

Adaptateur : MIT. Suite T-REX vendorisee : voir [LICENSE.md](./LICENSE.md) (GPL-3.0). Voir aussi [NOTICE](../NOTICE).
