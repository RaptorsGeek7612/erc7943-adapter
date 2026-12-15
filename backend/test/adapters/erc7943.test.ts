import { expect } from 'chai';
import { ethers } from 'hardhat';
import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { deployFullSuiteFixture } from '../fixtures/deploy-full-suite.fixture';

/**
 * L'adaptateur est testé contre un VRAI token T-REX, pas contre une doublure.
 *
 * C'est le seul moyen de valider la traduction : si `isFrozen`,
 * `getFrozenTokens` ou `identityRegistry()` n'ont pas la forme attendue,
 * un mock le cacherait et le déploiement réel le révélerait trop tard.
 *
 * Interface visée : ERC-7943 version finale, jetons fongibles (0x3edbb4c4).
 */
describe('ERC7943Adapter', () => {
  async function setup() {
    const context = await loadFixture(deployFullSuiteFixture);
    const adapter = await ethers.deployContract('ERC7943Adapter', [context.suite.token.address]);
    await adapter.deployed();
    return { ...context, adapter };
  }

  async function withAgent() {
    const ctx = await setup();
    await ctx.suite.token.connect(ctx.accounts.deployer).addAgent(ctx.adapter.address);
    return ctx;
  }

  /** Positions, dans les journaux du reçu, de l'événement de l'adaptateur et du Transfer du token. */
  function logPositions(ctx: Awaited<ReturnType<typeof withAgent>>, receipt: any, eventName: string) {
    const { adapter, suite } = ctx;
    const transferTopic = suite.token.interface.getEventTopic('Transfer');
    const adapterIndexes: number[] = [];
    const transferIndexes: number[] = [];
    receipt.logs.forEach((log: any, index: number) => {
      if (log.address === adapter.address) {
        const parsed = adapter.interface.parseLog(log);
        if (parsed.name === eventName) adapterIndexes.push(index);
      } else if (log.address === suite.token.address && log.topics[0] === transferTopic) {
        transferIndexes.push(index);
      }
    });
    return { adapterIndexes, transferIndexes };
  }

  describe('lecture déléguée', () => {
    it('autorise un transfert entre deux porteurs vérifiés', async () => {
      const { adapter, accounts } = await setup();
      expect(await adapter.canSend(accounts.aliceWallet.address)).to.be.true;
      expect(await adapter.canReceive(accounts.bobWallet.address)).to.be.true;
      expect(await adapter.canTransfer(accounts.aliceWallet.address, accounts.bobWallet.address, 1)).to.be.true;
    });

    it('refuse un destinataire sans identité enregistrée', async () => {
      const { adapter, accounts } = await setup();
      const stranger = accounts.anotherWallet.address;
      expect(await adapter.canReceive(stranger)).to.be.false;
      expect(await adapter.canTransfer(accounts.aliceWallet.address, stranger, 1)).to.be.false;
    });

    it('refuse au-delà du solde disponible quand des jetons sont gelés', async () => {
      const { adapter, accounts, suite } = await setup();
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      const balance = await suite.token.balanceOf(alice);
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(alice, 100);
      // Limite exacte acceptée, un jeton de plus refusé.
      expect(await adapter.canTransfer(alice, bob, balance.sub(100))).to.be.true;
      expect(await adapter.canTransfer(alice, bob, balance.sub(99))).to.be.false;
    });

    it('reflète une pause du token dans canTransfer seulement', async () => {
      const { adapter, accounts, suite } = await setup();
      await suite.token.connect(accounts.tokenAgent).pause();
      expect(await adapter.canTransfer(accounts.aliceWallet.address, accounts.bobWallet.address, 1)).to.be.false;
      expect(await adapter.canSend(accounts.aliceWallet.address)).to.be.true;
      expect(await adapter.canReceive(accounts.bobWallet.address)).to.be.true;
    });

    it('reflète un gel total d\'adresse', async () => {
      const { adapter, accounts, suite } = await setup();
      await suite.token.connect(accounts.tokenAgent).setAddressFrozen(accounts.aliceWallet.address, true);
      expect(await adapter.canSend(accounts.aliceWallet.address)).to.be.false;
      expect(await adapter.canReceive(accounts.aliceWallet.address)).to.be.false;
      expect(await adapter.canTransfer(accounts.aliceWallet.address, accounts.bobWallet.address, 1)).to.be.false;
    });
  });

  describe('gel partiel', () => {
    it('renvoie la quantité gelée partiellement', async () => {
      const { adapter, accounts, suite } = await setup();
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(accounts.aliceWallet.address, 100);
      expect(await adapter.getFrozenTokens(accounts.aliceWallet.address)).to.equal(100);
    });

    it('réduit la part transférable du montant gelé', async () => {
      const { adapter, accounts, suite } = await setup();
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      const balance = await suite.token.balanceOf(alice);
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(alice, 100);
      expect(await adapter.canTransfer(alice, bob, balance.sub(100))).to.be.true;
      expect(await adapter.canTransfer(alice, bob, balance.sub(99))).to.be.false;
    });

    /**
     * La divergence assumée n° 3 du README : ERC-7943 ne connaît que des
     * quantités, pas de gel total. Une adresse entièrement gelée doit donc
     * remonter son solde entier, sinon un consommateur croirait des jetons
     * disponibles alors qu'aucun ne bouge.
     */
    it('remonte le solde entier quand l\'adresse est totalement gelée', async () => {
      const { adapter, accounts, suite } = await setup();
      const balance = await suite.token.balanceOf(accounts.aliceWallet.address);
      await suite.token.connect(accounts.tokenAgent).setAddressFrozen(accounts.aliceWallet.address, true);
      expect(await adapter.getFrozenTokens(accounts.aliceWallet.address)).to.equal(balance);
    });
  });

  describe('écriture sans le rôle d\'agent', () => {
    it('revert sur forcedTransfer tant que le rôle n\'est pas accordé', async () => {
      const { adapter, accounts } = await setup();
      await expect(
        adapter
          .connect(accounts.tokenAgent)
          .forcedTransfer(accounts.aliceWallet.address, accounts.bobWallet.address, 1),
      ).to.be.revertedWith('AgentRole: caller does not have the Agent role');
    });

    it('revert sur setFrozenTokens tant que le rôle n\'est pas accordé', async () => {
      const { adapter, accounts } = await setup();
      await expect(
        adapter.connect(accounts.tokenAgent).setFrozenTokens(accounts.aliceWallet.address, 100),
      ).to.be.revertedWith('AgentRole: caller does not have the Agent role');
    });
  });

  describe('écriture avec le rôle d\'agent', () => {
    it('exécute un transfert forcé et émet ForcedTransfer', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const before = await suite.token.balanceOf(accounts.bobWallet.address);
      await expect(
        adapter
          .connect(accounts.tokenAgent)
          .forcedTransfer(accounts.aliceWallet.address, accounts.bobWallet.address, 50),
      )
        .to.emit(adapter, 'ForcedTransfer')
        .withArgs(accounts.aliceWallet.address, accounts.bobWallet.address, 50);
      expect(await suite.token.balanceOf(accounts.bobWallet.address)).to.equal(before.add(50));
    });

    /**
     * Le point le plus délicat du contrat : ERC-7943 écrase une quantité,
     * ERC-3643 gèle et dégèle de façon incrémentale. L'adaptateur calcule
     * le delta. Ce test parcourt les deux sens et le cas sans changement.
     */
    it('traduit setFrozenTokens dans les deux sens', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;

      await adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 100);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(100);

      // Vers le haut : gel incrémental de 150.
      await adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 250);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(250);

      // Vers le bas : dégel incrémental de 200.
      await adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 50);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(50);

      // Valeur identique : aucun appel, aucun effet.
      await adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 50);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(50);

      // Retour à zéro.
      await adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 0);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(0);
    });

    it('émet Frozen avec la quantité cible, pas le delta', async () => {
      const { adapter, accounts } = await withAgent();
      await adapter.connect(accounts.tokenAgent).setFrozenTokens(accounts.aliceWallet.address, 100);
      await expect(adapter.connect(accounts.tokenAgent).setFrozenTokens(accounts.aliceWallet.address, 300))
        .to.emit(adapter, 'Frozen')
        .withArgs(accounts.aliceWallet.address, 300);
    });
  });

  describe('contrôle de l\'appelant', () => {
    it('refuse forcedTransfer à un tiers', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;

      await expect(adapter.connect(accounts.anotherWallet).forcedTransfer(alice, bob, 50))
        .to.be.revertedWithCustomError(adapter, 'CallerNotTokenAgent')
        .withArgs(accounts.anotherWallet.address);
      expect(await suite.token.balanceOf(alice)).to.equal(1000);
      expect(await suite.token.balanceOf(bob)).to.equal(500);
    });

    it('refuse setFrozenTokens à un tiers', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;

      await expect(adapter.connect(accounts.anotherWallet).setFrozenTokens(alice, 100))
        .to.be.revertedWithCustomError(adapter, 'CallerNotTokenAgent')
        .withArgs(accounts.anotherWallet.address);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(0);
    });

    it('le propriétaire du token n\'est pas agent pour autant', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;

      await expect(adapter.connect(accounts.deployer).setFrozenTokens(alice, 100))
        .to.be.revertedWithCustomError(adapter, 'CallerNotTokenAgent')
        .withArgs(accounts.deployer.address);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(0);
    });

    it('un agent retiré du token perd aussitôt l\'accès', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;

      await adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 100);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(100);

      await suite.token.connect(accounts.deployer).removeAgent(accounts.tokenAgent.address);

      await expect(adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 200))
        .to.be.revertedWithCustomError(adapter, 'CallerNotTokenAgent')
        .withArgs(accounts.tokenAgent.address);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(100);
    });
  });

  describe('introspection', () => {
    /**
     * I1 : l'identifiant est comparé à la constante écrite en dur, JAMAIS au
     * contrat lui-même. S'il échoue, les signatures de IERC7943.sol sont
     * fausses : on corrige l'interface, pas ce test.
     */
    it('déclare l\'identifiant 0x3edbb4c4 de la norme finale et le supporte', async () => {
      const { adapter } = await setup();
      expect(await adapter.erc7943InterfaceId()).to.equal('0x3edbb4c4');
      expect(await adapter.supportsInterface('0x3edbb4c4')).to.be.true;
      expect(await adapter.supportsInterface('0x01ffc9a7')).to.be.true; // ERC-165
      expect(await adapter.supportsInterface('0xffffffff')).to.be.false;
      expect(await adapter.supportsInterface('0x5abd1f73')).to.be.false; // ancien brouillon
    });
  });

  describe('alignement sur le token réel (norme finale)', () => {
    // N1, D13 : T-REX ne vérifie jamais l'identité de l'expéditeur.
    it('N1 : un expéditeur sans identité peut envoyer, et le token le laisse faire', async () => {
      const { adapter, accounts, suite } = await setup();
      const alice = accounts.aliceWallet;
      await suite.identityRegistry.connect(accounts.tokenAgent).deleteIdentity(alice.address);
      expect(await suite.identityRegistry.isVerified(alice.address)).to.be.false;

      expect(await adapter.canSend(alice.address)).to.be.true;
      expect(await adapter.canTransfer(alice.address, accounts.bobWallet.address, 1)).to.be.true;

      const bobBefore = await suite.token.balanceOf(accounts.bobWallet.address);
      await suite.token.connect(alice).transfer(accounts.bobWallet.address, 1);
      expect(await suite.token.balanceOf(accounts.bobWallet.address)).to.equal(bobBefore.add(1));
    });

    // N2, D14 : sans gel, un manque de solde n'est pas refusé par les règles.
    it('N2 : montant supérieur au solde sans gel, canTransfer vrai et c\'est le token qui refuse', async () => {
      const { adapter, accounts, suite } = await setup();
      const alice = accounts.aliceWallet;
      const balance = await suite.token.balanceOf(alice.address);
      expect(await adapter.canTransfer(alice.address, accounts.bobWallet.address, balance.add(1))).to.be.true;
      await expect(
        suite.token.connect(alice).transfer(accounts.bobWallet.address, balance.add(1)),
      ).to.be.revertedWith('Insufficient Balance');
    });

    // N3 : contrat de compliance existant du dépôt, CountryRestrictionsTest
    // (contracts/compliance/legacy/test), qui refuse un pays de destinataire.
    it('N3 : une compliance qui refuse donne canTransfer faux', async () => {
      const { adapter, accounts, suite } = await setup();
      const alice = accounts.aliceWallet;
      const bob = accounts.bobWallet;
      const compliance = await ethers.deployContract('CountryRestrictionsTest', accounts.deployer);
      await suite.token.connect(accounts.deployer).setCompliance(compliance.address);

      // Aucun pays restreint : la compliance laisse passer.
      expect(await adapter.canTransfer(alice.address, bob.address, 1)).to.be.true;

      // Bob est enregistré avec le pays 666 dans la fixture.
      await compliance.connect(accounts.deployer).addCountryRestriction(666);
      expect(await adapter.canTransfer(alice.address, bob.address, 1)).to.be.false;
      // La compliance ne fait pas partie de canReceive.
      expect(await adapter.canReceive(bob.address)).to.be.true;
      await expect(suite.token.connect(alice).transfer(bob.address, 1)).to.be.revertedWith('Transfer not possible');
    });

    // N4 : « MUST NOT revert » pour les lectures. try/catch n'attrape pas un compte sans code.
    it('N4 : registre sans isVerified, puis compte sans code : les lectures renvoient faux sans revert', async () => {
      const { adapter, accounts, suite } = await setup();
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;

      // Un contrat sans isVerified ni fonction de repli : l'appel échoue.
      await suite.token.connect(accounts.deployer).setIdentityRegistry(suite.defaultCompliance.address);
      expect(await adapter.canReceive(bob)).to.be.false;
      expect(await adapter.canTransfer(alice, bob, 1)).to.be.false;
      expect(await adapter.canSend(alice)).to.be.true;
      expect(await adapter.getFrozenTokens(alice)).to.equal(0);

      // Un compte sans code.
      await suite.token.connect(accounts.deployer).setIdentityRegistry(accounts.anotherWallet.address);
      expect(await adapter.canReceive(bob)).to.be.false;
      expect(await adapter.canTransfer(alice, bob, 1)).to.be.false;
      expect(await adapter.canSend(alice)).to.be.true;
      expect(await adapter.getFrozenTokens(alice)).to.equal(0);
    });

    // N5, D5
    it('N5 : transfert forcé vers une adresse gelée refusé, soldes inchangés', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      await suite.token.connect(accounts.tokenAgent).setAddressFrozen(bob, true);

      await expect(adapter.connect(accounts.tokenAgent).forcedTransfer(alice, bob, 50))
        .to.be.revertedWithCustomError(adapter, 'ERC7943CannotReceive')
        .withArgs(bob);
      expect(await suite.token.balanceOf(alice)).to.equal(1000);
      expect(await suite.token.balanceOf(bob)).to.equal(500);
    });

    // N6, D5
    it('N6 : transfert forcé vers une adresse non vérifiée refusé', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;
      const stranger = accounts.anotherWallet.address;

      await expect(adapter.connect(accounts.tokenAgent).forcedTransfer(alice, stranger, 50))
        .to.be.revertedWithCustomError(adapter, 'ERC7943CannotReceive')
        .withArgs(stranger);
      expect(await suite.token.balanceOf(alice)).to.equal(1000);
      expect(await suite.token.balanceOf(stranger)).to.equal(0);
    });

    // N7, D6
    it('N7 : transfert forcé pendant une pause, il réussit', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      await suite.token.connect(accounts.tokenAgent).pause();

      await adapter.connect(accounts.tokenAgent).forcedTransfer(alice, bob, 50);
      expect(await suite.token.balanceOf(alice)).to.equal(950);
      expect(await suite.token.balanceOf(bob)).to.equal(550);
    });

    // N8 : l'ordre est le cœur du test. Le token dégèle tout seul si l'adaptateur ne l'a pas fait,
    // et Frozen manquerait.
    it('N8 : transfert forcé entamant des jetons gelés, Frozen avant Transfer', async () => {
      const ctx = await withAgent();
      const { adapter, accounts, suite } = ctx;
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(alice, 100);

      // Part libre : 900. Un transfert de 950 entame 50 jetons gelés.
      const tx = await adapter.connect(accounts.tokenAgent).forcedTransfer(alice, bob, 950);
      const receipt = await tx.wait();
      const { adapterIndexes: frozenAt, transferIndexes } = logPositions(ctx, receipt, 'Frozen');
      const { adapterIndexes: forcedAt } = logPositions(ctx, receipt, 'ForcedTransfer');

      expect(frozenAt).to.have.lengthOf(1);
      expect(transferIndexes).to.have.lengthOf(1);
      expect(forcedAt).to.have.lengthOf(1);
      expect(frozenAt[0]).to.be.lessThan(transferIndexes[0]);
      expect(transferIndexes[0]).to.be.lessThan(forcedAt[0]);

      const frozenEvent = adapter.interface.parseLog(receipt.logs[frozenAt[0]]);
      expect(frozenEvent.args.account).to.equal(alice);
      expect(frozenEvent.args.amount).to.equal(50);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(50);
      expect(await suite.token.balanceOf(alice)).to.equal(50);
    });

    // N9, D15 : adresse à la fois totalement et partiellement gelée.
    it('N9 : transfert forcé depuis une adresse totalement gelée, Frozen(solde - montant) avant Transfer', async () => {
      const ctx = await withAgent();
      const { adapter, accounts, suite } = ctx;
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(alice, 100);
      await suite.token.connect(accounts.tokenAgent).setAddressFrozen(alice, true);

      // Cas a : le gel partiel n'a pas besoin d'être entamé (part libre 900 >= 400).
      // On publie quand même solde - montant = 600, pas la quantité partielle (100).
      let tx = await adapter.connect(accounts.tokenAgent).forcedTransfer(alice, bob, 400);
      let receipt = await tx.wait();
      let positions = logPositions(ctx, receipt, 'Frozen');
      expect(positions.adapterIndexes).to.have.lengthOf(1);
      expect(positions.transferIndexes).to.have.lengthOf(1);
      expect(positions.adapterIndexes[0]).to.be.lessThan(positions.transferIndexes[0]);
      let frozenEvent = adapter.interface.parseLog(receipt.logs[positions.adapterIndexes[0]]);
      expect(frozenEvent.args.amount).to.equal(600);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(100);
      expect(await adapter.getFrozenTokens(alice)).to.equal(600);
      expect(await suite.token.isFrozen(alice)).to.be.true;

      // Cas b : le gel partiel doit être entamé. Solde 600, gel partiel porté à 500, part libre 100.
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(alice, 400);
      tx = await adapter.connect(accounts.tokenAgent).forcedTransfer(alice, bob, 400);
      receipt = await tx.wait();
      positions = logPositions(ctx, receipt, 'Frozen');
      expect(positions.adapterIndexes).to.have.lengthOf(1);
      expect(positions.transferIndexes).to.have.lengthOf(1);
      expect(positions.adapterIndexes[0]).to.be.lessThan(positions.transferIndexes[0]);
      frozenEvent = adapter.interface.parseLog(receipt.logs[positions.adapterIndexes[0]]);
      expect(frozenEvent.args.amount).to.equal(200);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(200);
      expect(await adapter.getFrozenTokens(alice)).to.equal(200);
      expect(await suite.token.balanceOf(alice)).to.equal(200);
      expect(await suite.token.isFrozen(alice)).to.be.true;
    });

    // N10, D7
    it('N10 : setFrozenTokens refusé sur une adresse totalement gelée', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;
      await suite.token.connect(accounts.tokenAgent).setAddressFrozen(alice, true);

      await expect(adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, 10))
        .to.be.revertedWithCustomError(adapter, 'AccountFullyFrozen')
        .withArgs(alice);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(0);
    });

    // N11 : limite documentée, T-REX ne peut pas geler plus que le solde.
    it('N11 : geler plus que le solde est refusé par le token', async () => {
      const { adapter, accounts, suite } = await withAgent();
      const alice = accounts.aliceWallet.address;
      const balance = await suite.token.balanceOf(alice);

      await expect(
        adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, balance.add(1)),
      ).to.be.revertedWith('Amount exceeds available balance');
      expect(await suite.token.getFrozenTokens(alice)).to.equal(0);

      // Le solde exact reste acceptable.
      await adapter.connect(accounts.tokenAgent).setFrozenTokens(alice, balance);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(balance);
    });

    // N12
    it('N12 : les deux écritures renvoient true', async () => {
      const { adapter, accounts } = await withAgent();
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      const agent = adapter.connect(accounts.tokenAgent);

      expect(await agent.callStatic.setFrozenTokens(alice, 10)).to.be.true;
      expect(await agent.callStatic.forcedTransfer(alice, bob, 10)).to.be.true;
    });

    // N13 : pour tout montant <= solde, canTransfer et token.transfer donnent le même verdict.
    it('N13 : scénarios où montant <= solde, canTransfer a le même verdict que token.transfer', async () => {
      type Ctx = Awaited<ReturnType<typeof setup>>;
      const scenarios: { nom: string; to: 'bob' | 'stranger'; amount: number; prepare?: (c: Ctx) => Promise<void> }[] = [
        { nom: 'cas nominal', to: 'bob', amount: 1 },
        { nom: 'tout le solde', to: 'bob', amount: 1000 },
        {
          nom: 'limite exacte de la part libre',
          to: 'bob',
          amount: 900,
          prepare: async (c) => {
            await c.suite.token.connect(c.accounts.tokenAgent).freezePartialTokens(c.accounts.aliceWallet.address, 100);
          },
        },
        {
          nom: 'un jeton gelé de trop',
          to: 'bob',
          amount: 901,
          prepare: async (c) => {
            await c.suite.token.connect(c.accounts.tokenAgent).freezePartialTokens(c.accounts.aliceWallet.address, 100);
          },
        },
        {
          nom: 'expéditeur totalement gelé',
          to: 'bob',
          amount: 1,
          prepare: async (c) => {
            await c.suite.token.connect(c.accounts.tokenAgent).setAddressFrozen(c.accounts.aliceWallet.address, true);
          },
        },
        {
          nom: 'destinataire totalement gelé',
          to: 'bob',
          amount: 1,
          prepare: async (c) => {
            await c.suite.token.connect(c.accounts.tokenAgent).setAddressFrozen(c.accounts.bobWallet.address, true);
          },
        },
        {
          nom: 'token en pause',
          to: 'bob',
          amount: 1,
          prepare: async (c) => {
            await c.suite.token.connect(c.accounts.tokenAgent).pause();
          },
        },
        { nom: 'destinataire non vérifié', to: 'stranger', amount: 1 },
        {
          nom: 'expéditeur sans identité',
          to: 'bob',
          amount: 1,
          prepare: async (c) => {
            await c.suite.identityRegistry
              .connect(c.accounts.tokenAgent)
              .deleteIdentity(c.accounts.aliceWallet.address);
          },
        },
      ];

      for (const scenario of scenarios) {
        const ctx = await setup();
        if (scenario.prepare) await scenario.prepare(ctx);
        const { adapter, accounts, suite } = ctx;
        const alice = accounts.aliceWallet;
        const to = scenario.to === 'bob' ? accounts.bobWallet.address : accounts.anotherWallet.address;

        const verdict = await adapter.canTransfer(alice.address, to, scenario.amount);
        let tokenAccepts = true;
        try {
          await suite.token.connect(alice).callStatic.transfer(to, scenario.amount);
        } catch {
          tokenAccepts = false;
        }
        expect(verdict, scenario.nom).to.equal(tokenAccepts);
      }
    });

    // N14 : montant nul ou supérieur au solde, l'adaptateur ne dégèle rien et ne publie aucun Frozen.
    it('N14 : transfert forcé de montant nul ou supérieur au solde, aucun Frozen', async () => {
      const ctx = await withAgent();
      const { adapter, accounts, suite } = ctx;
      const alice = accounts.aliceWallet.address;
      const bob = accounts.bobWallet.address;
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(alice, 100);

      // Montant nul : la transaction réussit, rien n'est dégelé.
      const tx = await adapter.connect(accounts.tokenAgent).forcedTransfer(alice, bob, 0);
      const receipt = await tx.wait();
      expect(logPositions(ctx, receipt, 'Frozen').adapterIndexes).to.have.lengthOf(0);
      expect(await suite.token.getFrozenTokens(alice)).to.equal(100);
      expect(await suite.token.balanceOf(alice)).to.equal(1000);
      expect(await suite.token.balanceOf(bob)).to.equal(500);

      // Montant supérieur au solde : c'est le token qui refuse, rien n'a bougé.
      await expect(adapter.connect(accounts.tokenAgent).forcedTransfer(alice, bob, 1001)).to.be.revertedWith(
        'sender balance too low',
      );
      expect(await suite.token.getFrozenTokens(alice)).to.equal(100);
      expect(await suite.token.balanceOf(alice)).to.equal(1000);
    });

    // N15 : gel partiel égal à tout le solde, la part libre est nulle.
    it('N15 : gel partiel égal à tout le solde, transfert forcé avec Frozen avant Transfer', async () => {
      const ctx = await withAgent();
      const { adapter, accounts, suite } = ctx;
      const alice = accounts.aliceWallet;
      const bob = accounts.bobWallet.address;
      await suite.token.connect(accounts.tokenAgent).freezePartialTokens(alice.address, 1000);
      expect(await suite.token.isFrozen(alice.address)).to.be.false;

      expect(await adapter.canSend(alice.address)).to.be.true;
      expect(await adapter.canTransfer(alice.address, bob, 1)).to.be.false;
      await expect(suite.token.connect(alice).transfer(bob, 1)).to.be.revertedWith('Insufficient Balance');

      const tx = await adapter.connect(accounts.tokenAgent).forcedTransfer(alice.address, bob, 400);
      const receipt = await tx.wait();
      const { adapterIndexes: frozenAt, transferIndexes } = logPositions(ctx, receipt, 'Frozen');
      expect(frozenAt).to.have.lengthOf(1);
      expect(transferIndexes).to.have.lengthOf(1);
      expect(frozenAt[0]).to.be.lessThan(transferIndexes[0]);

      const frozenEvent = adapter.interface.parseLog(receipt.logs[frozenAt[0]]);
      expect(frozenEvent.args.account).to.equal(alice.address);
      expect(frozenEvent.args.amount).to.equal(600);
      expect(await suite.token.getFrozenTokens(alice.address)).to.equal(600);
      expect(await suite.token.balanceOf(alice.address)).to.equal(600);
    });
  });
});
