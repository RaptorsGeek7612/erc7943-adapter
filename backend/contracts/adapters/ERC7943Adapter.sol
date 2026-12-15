// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

import {IERC165, IERC7943Fungible} from "./IERC7943.sol";

interface IERC3643Minimal {
    function balanceOf(address account) external view returns (uint256);
    function isFrozen(address account) external view returns (bool);
    function getFrozenTokens(address account) external view returns (uint256);
    function paused() external view returns (bool);
    function identityRegistry() external view returns (address);
    function compliance() external view returns (address);
    function forcedTransfer(address from, address to, uint256 amount) external returns (bool);
    function freezePartialTokens(address account, uint256 amount) external;
    function unfreezePartialTokens(address account, uint256 amount) external;
    function isAgent(address agent) external view returns (bool);
}

interface IIdentityRegistryMinimal {
    function isVerified(address account) external view returns (bool);
}

interface IComplianceMinimal {
    function canTransfer(address from, address to, uint256 amount) external view returns (bool);
}

/**
 * @title ERC7943Adapter
 * @notice Expose un token ERC-3643 existant à travers l'interface fongible
 *         finale d'ERC-7943 (identifiant ERC-165 0x3edbb4c4).
 *
 * @dev Pourquoi un adaptateur plutôt qu'une implémentation.
 *
 * ERC-7943 est un dénominateur commun destiné aux consommateurs : un pool
 * AMM, un protocole de prêt ou un agrégateur veulent poser une question de
 * conformité sans connaître l'implémentation sous-jacente. Le standard ne
 * prescrit ni identité, ni rôles, ni modèle de conformité.
 *
 * Un token ERC-3643 en production ne sera pas redéployé pour gagner une
 * interface. L'adaptateur est donc la bonne forme : il se place à côté,
 * traduit les questions, et ne détient rien.
 *
 * @dev Ce que l'adaptateur peut, et ne peut pas.
 *
 *   LECTURE   entièrement déléguée au token, à son registre d'identités et à
 *             sa compliance. Aucun état dupliqué, donc aucune divergence
 *             possible entre l'adaptateur et la vérité on-chain. La norme
 *             interdit aux lectures de revert : un registre ou une compliance
 *             qui échoue, ou qui n'a pas de code, donne « faux ». Limite : si
 *             le token lui-même échoue, ou si l'un d'eux répond par des
 *             données mal formées, la lecture échoue aussi.
 *
 *   ÉCRITURE  `forcedTransfer` et `setFrozenTokens` exigent deux conditions :
 *             l'appelant doit être agent du token (`token.isAgent`), et CET
 *             adaptateur doit lui-même porter le rôle d'agent sur le token.
 *             Donner ce rôle à un contrat est une décision de gouvernance
 *             lourde : c'est déplacer la confiance vers le contrôle d'accès
 *             de ce contrat. La liste des agents du token reste la seule
 *             source de vérité : retirer un agent sur le token lui coupe
 *             aussitôt l'adaptateur. Tant que l'adaptateur n'a pas le rôle,
 *             les écritures revert. C'est volontaire : un adaptateur qui
 *             échoue silencieusement sur une saisie ordonnée par un juge
 *             serait pire qu'inutile.
 *
 * @dev Divergences assumées avec le standard.
 *
 * 1. Plus de `tokenId` : la version finale de la norme n'en a pas pour les
 *    jetons fongibles, et ERC-3643 est purement fongible.
 *
 * 2. `setFrozenTokens` écrase la quantité gelée, alors qu'ERC-3643 expose
 *    un gel et un dégel partiels incrémentaux. L'adaptateur calcule le delta
 *    et appelle la bonne fonction. La norme veut pouvoir geler plus que le
 *    solde ; T-REX le refuse (« Amount exceeds available balance ») et
 *    l'adaptateur ne tient pas de comptabilité parallèle pour le contourner :
 *    geler au-delà du solde revert, c'est une limite connue.
 *
 * 3. Le gel TOTAL d'une adresse (`isFrozen`) n'a pas d'équivalent dans
 *    ERC-7943, qui ne connaît que des quantités. `getFrozenTokens` renvoie
 *    donc le solde entier quand l'adresse est intégralement gelée — sinon un
 *    consommateur croirait des jetons disponibles alors qu'aucun ne bouge.
 *    Pour la même raison, `setFrozenTokens` est refusé sur une adresse
 *    totalement gelée (`AccountFullyFrozen`) : la quantité gelée y est déjà
 *    le solde entier, la réécrire serait trompeur.
 *
 * 4. `canTransfer` ne refuse pas un simple manque de solde (la norme l'interdit
 *    explicitement) : sans jetons gelés, un montant supérieur au solde reçoit
 *    « vrai » côté règles, et c'est le token qui refuse ensuite. Un
 *    consommateur qui veut une réponse complète doit AUSSI lire `balanceOf`.
 *
 * 5. `canSend` ne regarde que le gel total : T-REX ne vérifie jamais l'identité
 *    de l'expéditeur lors d'un transfert, seulement celle du destinataire.
 *    L'adaptateur répond ce que le token fait réellement.
 *
 * 6. La pause du token compte dans `canTransfer` seulement. `canSend` et
 *    `canReceive` restent vrais pendant une pause, et `forcedTransfer`
 *    fonctionne pendant une pause (T-REX l'autorise).
 *
 * 7. Un transfert forcé vers une adresse qui ne peut pas recevoir (gelée ou
 *    non vérifiée) est refusé (`ERC7943CannotReceive`).
 */
contract ERC7943Adapter is IERC7943Fungible {

    IERC3643Minimal public immutable token;

    error ForcedTransferFailed();
    error CallerNotTokenAgent(address caller);
    error AccountFullyFrozen(address account);

    constructor(address _token) {
        token = IERC3643Minimal(_token);
    }

    modifier onlyTokenAgent() {
        if (!token.isAgent(msg.sender)) revert CallerNotTokenAgent(msg.sender);
        _;
    }

    // --- lecture --------------------------------------------------------------

    /// @inheritdoc IERC7943Fungible
    /// @dev Seul le gel total compte : T-REX ne vérifie pas l'expéditeur
    ///      au-delà (voir divergence n° 5).
    function canSend(address account) public view returns (bool) {
        return !token.isFrozen(account);
    }

    /// @inheritdoc IERC7943Fungible
    function canReceive(address account) public view returns (bool) {
        return !token.isFrozen(account) && _isVerified(account);
    }

    /**
     * @inheritdoc IERC7943Fungible
     * @dev Suit l'exemple officiel de la norme : la part non gelée n'est
     *      comparée au montant que s'il y a des jetons gelés. Sans gel, un
     *      montant supérieur au solde n'est pas refusé ici (divergence n° 4).
     *      L'ordre compte pour le coût : les lectures locales avant l'appel à
     *      la compliance, qui boucle sur tous les modules branchés.
     */
    function canTransfer(address from, address to, uint256 amount)
        external
        view
        returns (bool)
    {
        if (token.paused()) return false;
        uint256 frozen = token.getFrozenTokens(from);
        if (frozen > 0) {
            uint256 balance = token.balanceOf(from);
            uint256 unfrozen = balance > frozen ? balance - frozen : 0;
            if (amount > unfrozen) return false;
        }
        if (!canSend(from) || !canReceive(to)) return false;
        return _isCompliant(from, to, amount);
    }

    /// @inheritdoc IERC7943Fungible
    function getFrozenTokens(address account) external view returns (uint256) {
        // Une adresse entièrement gelée n'a aucun jeton mobilisable.
        // Renvoyer seulement le gel partiel induirait le consommateur en erreur.
        if (token.isFrozen(account)) return token.balanceOf(account);
        return token.getFrozenTokens(account);
    }

    // --- écriture -------------------------------------------------------------

    /**
     * @inheritdoc IERC7943Fungible
     * @dev Traduit une quantité cible en gel ou dégel incrémental.
     *      Réservé aux agents du token (onlyTokenAgent) : le token ne voit que
     *      l'adaptateur comme appelant, c'est donc ici que l'on vérifie qui agit.
     */
    function setFrozenTokens(address account, uint256 amount)
        external
        onlyTokenAgent
        returns (bool)
    {
        if (token.isFrozen(account)) revert AccountFullyFrozen(account);
        uint256 current = token.getFrozenTokens(account);
        if (amount > current) {
            token.freezePartialTokens(account, amount - current);
        } else if (amount < current) {
            token.unfreezePartialTokens(account, current - amount);
        }
        // Evenement emis apres l'appel au token : resultat Slither
        // reentrancy-events trie et accepte, voir AUDIT.md (Findings acceptes).
        // slither-disable-next-line reentrancy-events
        emit Frozen(account, amount);
        return true;
    }

    /// @inheritdoc IERC7943Fungible
    /// @dev Réservé aux agents du token (onlyTokenAgent).
    ///      Le destinataire doit pouvoir recevoir (ni gelé, ni non vérifié) :
    ///      T-REX ne contrôle pas le gel du destinataire dans un transfert forcé.
    ///      Le dégel nécessaire est fait AVANT, par l'adaptateur, pour que
    ///      l'événement Frozen précède le Transfer du token (la norme l'exige).
    ///      Le retour est verifie explicitement : IERC3643Minimal ne garantit
    ///      pas un revert sur echec (T-REX le fait, mais l'interface cible
    ///      generiquement tout token ERC-3643). Emettre ForcedTransfer alors
    ///      que le transfert sous-jacent a echoue serait le silencieux-mais-faux
    ///      exactement ce que cet adaptateur s'interdit ailleurs (role d'agent).
    function forcedTransfer(address from, address to, uint256 amount)
        external
        onlyTokenAgent
        returns (bool)
    {
        if (!canReceive(to)) revert ERC7943CannotReceive(to);
        _unfreezeBeforeForcedTransfer(from, amount);
        if (!token.forcedTransfer(from, to, amount)) revert ForcedTransferFailed();
        // Evenement emis apres l'appel au token : resultat Slither
        // reentrancy-events trie et accepte, voir AUDIT.md (Findings acceptes).
        // slither-disable-next-line reentrancy-events
        emit ForcedTransfer(from, to, amount);
        return true;
    }

    // --- introspection --------------------------------------------------------

    /**
     * @dev L'interfaceId est calculé à partir de l'interface déclarée dans
     *      IERC7943.sol, et le test I1 le compare à la constante 0x3edbb4c4
     *      écrite en dur : si les signatures dérivent, ce test casse.
     */
    function supportsInterface(bytes4 interfaceId) external pure override returns (bool) {
        return
            interfaceId == type(IERC7943Fungible).interfaceId ||
            interfaceId == type(IERC165).interfaceId;
    }

    /// @notice Expose l'interfaceId effectif, pour vérification contre la norme.
    function erc7943InterfaceId() external pure returns (bytes4) {
        return type(IERC7943Fungible).interfaceId;
    }

    // --- interne --------------------------------------------------------------

    /// @dev Registre sans code, ou qui échoue : « non vérifié », jamais de revert.
    ///      `try / catch` n'attrape pas un appel vers un compte sans code (le
    ///      contrôle d'existence du code a lieu avant l'appel) : d'où le test.
    function _isVerified(address account) internal view returns (bool) {
        address registry = token.identityRegistry();
        if (registry.code.length == 0) return false;
        try IIdentityRegistryMinimal(registry).isVerified(account) returns (bool verified) {
            return verified;
        } catch {
            return false;
        }
    }

    /// @dev Compliance sans code, ou qui échoue : « non conforme », jamais de revert.
    function _isCompliant(address from, address to, uint256 amount)
        internal
        view
        returns (bool)
    {
        address compliance = token.compliance();
        if (compliance.code.length == 0) return false;
        try IComplianceMinimal(compliance).canTransfer(from, to, amount) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }

    /**
     * @dev T-REX dégèle tout seul la part nécessaire dans `forcedTransfer`,
     *      mais sans que l'adaptateur puisse publier `Frozen` avant le
     *      `Transfer`. L'adaptateur dégèle donc lui-même, puis publie.
     *
     *      Montant nul ou supérieur au solde : rien à faire, le token tranche.
     *
     *      Adresse totalement gelée : `getFrozenTokens` renvoie le solde
     *      entier, donc après le transfert il vaudra `solde - montant`. C'est
     *      cette valeur qui est publiée, même si le gel partiel est autre.
     *      Le gel partiel est tout de même dégelé de la part nécessaire.
     */
    function _unfreezeBeforeForcedTransfer(address from, uint256 amount) internal {
        uint256 balance = token.balanceOf(from);
        if (amount == 0 || amount > balance) return;

        uint256 frozen = token.getFrozenTokens(from);
        uint256 free = balance > frozen ? balance - frozen : 0;
        uint256 newFrozen = frozen;
        if (amount > free) {
            uint256 toUnfreeze = amount - free;
            token.unfreezePartialTokens(from, toUnfreeze);
            newFrozen = frozen - toUnfreeze;
        }

        if (token.isFrozen(from)) {
            // Evenement emis apres un appel au token : resultat Slither
            // reentrancy-events trie et accepte, voir AUDIT.md (Findings acceptes).
            // slither-disable-next-line reentrancy-events
            emit Frozen(from, balance - amount);
        } else if (newFrozen != frozen) {
            // slither-disable-next-line reentrancy-events
            emit Frozen(from, newFrozen);
        }
    }
}
