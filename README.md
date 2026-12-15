# Adaptateur ERC-7943

Adaptateur exposant un token [ERC-3643](https://eips.ethereum.org/EIPS/eip-3643)
existant a travers l'interface [ERC-7943](https://eips.ethereum.org/EIPS/eip-7943)
(uRWA), sans le redeployer.

- **[`backend/`](./backend)** — contrats Solidity (`0.8.35` pour l'adaptateur),
  vendorises dans un clone de [T-REX](https://github.com/TokenySolutions/T-REX)
  (implementation de reference ERC-3643) pour tester contre un vrai token, pas
  une doublure. Hardhat, pnpm.
- **[`frontend/`](./frontend)** — console Next.js / Tailwind CSS / RainbowKit
  pour inspecter et administrer un adaptateur deploye. pnpm.
  En ligne : **https://erc7943-adapter.vercel.app**
- **[`docs/`](./docs)** — guides d'utilisation :
  - [Guide utilisateur](./docs/guide-utilisateur.md) — utiliser la console.
  - [Guide institutions](./docs/guide-institutions.md) — gouvernance du role
    d'agent, deploiement d'une instance propre, contexte reglementaire.

## Demarrage rapide

```bash
# Contrats
cd backend
pnpm install --ignore-scripts
pnpm exec hardhat compile
pnpm run test:adapter

# Interface
cd ../frontend
pnpm install
cp .env.example .env.local   # NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
pnpm dev
```

Voir le README de chaque dossier pour le detail (divergences assumees avec le
brouillon ERC-7943, choix de compilateur, variables d'environnement).

## Licences

L'adaptateur (`backend/contracts/adapters/`) et les tests Foundry
(`backend/test/foundry/`) sont sous MIT.
Le reste de `backend/` est une copie modifiee de T-REX 4.1.6 (Tokeny), sous
GPL v3 ou ulterieure (sauf `backend/lib/forge-std/`, sous MIT ou Apache-2.0) ;
ses 11 modules de conformite portant une mention CC BY-NC ont ete retires.
Aucune licence n'est encore choisie pour `frontend/` et `docs/`.
Detail dans [LICENSE](./LICENSE) et [NOTICE](./NOTICE).
