// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

import {Test} from "forge-std/Test.sol";
import {ERC7943Adapter} from "../../contracts/adapters/ERC7943Adapter.sol";
import {MockERC3643} from "./mocks/MockERC3643.sol";

/// @dev Complement Layer 2 (fuzzing) aux 31 tests deterministes de
///      test/adapters/erc7943.test.ts (qui restent la reference, contre un
///      vrai token T-REX). Ici on isole la logique PROPRE de l'adaptateur
///      avec un mock controlable, pour explorer des combinaisons de valeurs
///      (bornes de uint256, sequences aleatoires de gel/degel) qu'une
///      fixture T-REX fixe ne couvre pas facilement.
contract ERC7943AdapterFuzzTest is Test {
    ERC7943Adapter internal adapter;
    MockERC3643 internal token;

    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);

    function setUp() public {
        token = new MockERC3643();
        adapter = new ERC7943Adapter(address(token));
        token.setVerified(alice, true);
        token.setVerified(bob, true);
        token.setAgent(address(this), true);
    }

    /// @dev canTransfer ne doit jamais reverter par underflow (balance/frozen
    ///      a n'importe quelle valeur de uint256, y compris frozen > balance,
    ///      que la norme autorise). Sans jetons geles, le solde n'est pas
    ///      compare (la norme interdit de refuser pour un manque de solde) ;
    ///      avec des jetons geles, seule la part libre est transferable.
    function testFuzz_canTransfer_neverUnderflows(uint256 balance, uint256 frozen, uint256 amount) public {
        token.setBalance(alice, balance);
        token.setFrozenTokens(alice, frozen);

        bool result = adapter.canTransfer(alice, bob, amount);

        uint256 free = balance > frozen ? balance - frozen : 0;
        bool expected = frozen == 0 || amount <= free;
        assertEq(result, expected, "canTransfer doit refleter exactement la part libre");
    }

    /// @dev canTransfer doit renvoyer false pour toute condition bloquante,
    ///      independamment du solde (pause, gel total de l'expediteur ou du
    ///      destinataire, destinataire non verifie, refus de la compliance),
    ///      jamais reverter.
    function testFuzz_canTransfer_blockingConditionsAlwaysFalse(uint256 balance, uint256 amount, uint8 blockingCase)
        public
    {
        token.setBalance(alice, balance);
        blockingCase = uint8(bound(blockingCase, 0, 4));

        if (blockingCase == 0) token.setPaused(true);
        else if (blockingCase == 1) token.setIsFrozen(alice, true);
        else if (blockingCase == 2) token.setIsFrozen(bob, true);
        else if (blockingCase == 3) token.setVerified(bob, false);
        else token.setComplianceCanTransferReturn(false);

        assertFalse(adapter.canTransfer(alice, bob, amount), "une condition bloquante doit toujours donner false");
    }

    /// @dev setFrozenTokens traduit une quantite CIBLE en delta incremental
    ///      (divergence n2 du README). Pour toute paire (current, target),
    ///      l'appel doit se traduire par exactement le bon freeze/unfreeze,
    ///      jamais les deux, jamais un montant errone.
    function testFuzz_setFrozenTokens_translatesToExactDelta(uint128 current, uint128 target) public {
        // uint128 plutot que uint256 : evite l'overflow arithmetique du mock
        // (freezePartialTokens fait +=) sans reduire la portee du test, les
        // deltas restent arbitraires sur toute la plage utile.
        token.setFrozenTokens(alice, current);

        assertTrue(adapter.setFrozenTokens(alice, target));

        assertEq(token.getFrozenTokens(alice), target, "la quantite gelee doit atteindre exactement la cible");
    }

    /// @dev Repeter le meme appel (current == target) ne doit produire aucun
    ///      effet observable cote token.
    function testFuzz_setFrozenTokens_noOpWhenUnchanged(uint128 amount) public {
        token.setFrozenTokens(alice, amount);
        uint256 balanceBefore = token.balanceOf(alice);

        assertTrue(adapter.setFrozenTokens(alice, amount));

        assertEq(token.getFrozenTokens(alice), amount);
        assertEq(token.balanceOf(alice), balanceBefore);
    }

    /// @dev getFrozenTokens doit renvoyer le solde ENTIER quand l'adresse est
    ///      totalement gelee (divergence n3), quel que soit le solde ou le
    ///      gel partiel deja enregistre, jamais un melange des deux.
    function testFuzz_getFrozenTokens_totalFreezeReturnsFullBalance(uint256 balance, uint256 partialFrozen) public {
        token.setBalance(alice, balance);
        token.setFrozenTokens(alice, partialFrozen);
        token.setIsFrozen(alice, true);

        assertEq(adapter.getFrozenTokens(alice), balance);
    }

    /// @dev Regression du finding n1 de AUDIT.md (retour de forcedTransfer
    ///      non verifie). Si le token sous-jacent renvoie false (echec sans
    ///      revert), l'adaptateur doit reverter et NE PAS emettre
    ///      ForcedTransfer.
    function testFuzz_forcedTransfer_revertsWhenUnderlyingReturnsFalse(uint256 amount) public {
        token.setForcedTransferReturn(false);

        vm.expectRevert(abi.encodeWithSignature("ForcedTransferFailed()"));
        adapter.forcedTransfer(alice, bob, amount);
    }

    /// @dev Seul un agent du token peut ecrire : tout autre appelant doit
    ///      reverter avec CallerNotTokenAgent, sur les deux ecritures.
    function testFuzz_writes_revertForNonAgentCaller(address caller, uint256 amount) public {
        vm.assume(caller != address(this));

        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSignature("CallerNotTokenAgent(address)", caller));
        adapter.setFrozenTokens(alice, amount);

        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSignature("CallerNotTokenAgent(address)", caller));
        adapter.forcedTransfer(alice, bob, amount);
    }

    /// @dev F2 : la norme interdit aux lectures de reverter. Un registre ou
    ///      une compliance qui echoue, ou qui n'a pas de code, donne false.
    function testFuzz_reads_neverRevertWhenDependencyFails(uint256 amount, uint8 failingCase) public {
        failingCase = uint8(bound(failingCase, 0, 3));
        bool registryFails = failingCase < 2;

        if (failingCase == 0) token.setRegistryReverts(true);
        else if (failingCase == 1) token.setIdentityRegistry(address(0xDEAD));
        else if (failingCase == 2) token.setComplianceReverts(true);
        else token.setCompliance(address(0xDEAD));

        assertTrue(adapter.canSend(alice), "canSend ne depend ni du registre ni de la compliance");
        assertEq(adapter.canReceive(bob), !registryFails, "canReceive ne depend que du registre");
        assertFalse(adapter.canTransfer(alice, bob, amount), "une dependance en panne doit donner false");
    }

    /// @dev F3 : apres un transfert force, il ne peut pas rester plus de
    ///      jetons geles que de solde, et on ne degele jamais plus que
    ///      necessaire : le gel partiel final vaut min(gel, solde - montant).
    ///      Pour une adresse totalement gelee, l'adaptateur continue de
    ///      renvoyer le solde entier restant.
    function testFuzz_forcedTransfer_unfreezesExactlyWhatIsNeeded(
        uint256 balance,
        uint256 frozen,
        uint256 amount,
        bool fullyFrozen
    ) public {
        frozen = bound(frozen, 0, balance);
        amount = bound(amount, 0, balance);
        token.setBalance(alice, balance);
        token.setFrozenTokens(alice, frozen);
        token.setIsFrozen(alice, fullyFrozen);

        assertTrue(adapter.forcedTransfer(alice, bob, amount));

        uint256 remaining = balance - amount;
        assertEq(token.balanceOf(alice), remaining);
        assertEq(token.balanceOf(bob), amount);
        assertEq(token.getFrozenTokens(alice), frozen < remaining ? frozen : remaining, "gel partiel final inexact");
        if (fullyFrozen) assertEq(adapter.getFrozenTokens(alice), remaining);
    }
}
