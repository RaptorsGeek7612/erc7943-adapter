// SPDX-License-Identifier: MIT
pragma solidity 0.8.35;

/// @dev IERC165 déclaré localement : une seule fonction, et l'adaptateur
///      reste un projet sans dépendance externe.
interface IERC165 {
    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}

/**
 * ============================================================================
 *  ERC-7943 : statut FINAL, interface pour les jetons FONGIBLES
 * ============================================================================
 *
 *  Source : ethereum/ERCs, ERCS/erc-7943.md (statut Final).
 *  Identifiant ERC-165 attendu : 0x3edbb4c4. Le test I1 le compare à la
 *  constante écrite en dur : si cet identifiant diffère, les signatures
 *  ci-dessous sont fausses, et c'est ce fichier qu'il faut corriger.
 *
 *  Historique des noms (version initiale -> version finale) :
 *
 *    forceTransfer       -> forcedTransfer
 *    setFrozen           -> setFrozenTokens
 *    getFrozen           -> getFrozenTokens
 *    isUserAllowed       -> canSend / canReceive
 *    isTransferAllowed   -> canTransfer
 *
 *  La version finale n'a plus de `tokenId` pour les jetons fongibles : le
 *  ERC-20 et le ERC-3643 se branchent directement. Les variantes multi-jetons
 *  (ERC-1155) et non fongibles (ERC-721) ont leurs propres interfaces, que cet
 *  adaptateur ne porte pas.
 *
 *  TOUTE la dérive du standard est concentrée ici. L'adaptateur ne référence
 *  que cette interface : si un nom change, un seul fichier est à corriger.
 * ============================================================================
 */
interface IERC7943Fungible is IERC165 {

    /// @notice Signale un transfert exécuté sans consentement du porteur.
    event ForcedTransfer(address indexed from, address indexed to, uint256 amount);

    /// @notice Signale un changement de quantité gelée.
    event Frozen(address indexed account, uint256 amount);

    error ERC7943CannotSend(address account);
    error ERC7943CannotReceive(address account);
    error ERC7943CannotTransfer(address from, address to, uint256 amount);
    error ERC7943InsufficientUnfrozenBalance(address account, uint256 amount, uint256 unfrozen);

    /// @notice Transfert exécuté par une autorité, sans consentement du porteur.
    function forcedTransfer(address from, address to, uint256 amount)
        external
        returns (bool result);

    /// @notice Fixe la quantité gelée. Écrase la valeur précédente.
    /// @dev Accès restreint. La norme n'impose pas de modèle de rôles.
    function setFrozenTokens(address account, uint256 amount)
        external
        returns (bool result);

    /// @notice Le compte peut-il émettre des jetons.
    function canSend(address account) external view returns (bool allowed);

    /// @notice Le compte peut-il recevoir des jetons.
    function canReceive(address account) external view returns (bool allowed);

    /// @notice Quantité gelée, non transférable.
    function getFrozenTokens(address account) external view returns (uint256 amount);

    /// @notice Le transfert complet est-il autorisé, règles de conformité incluses.
    function canTransfer(address from, address to, uint256 amount)
        external
        view
        returns (bool allowed);
}
