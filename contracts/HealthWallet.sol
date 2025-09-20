// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract HealthWallet {
    struct ReportCore { string fileHash; address owner; }
    ReportCore[] private reports;
    mapping(uint256 => mapping(address => bool)) private reportAccess;
    mapping(address => uint256[]) private ownerToReportIds;

    event ReportUploaded(uint256 indexed reportId, address indexed owner, string fileHash);
    event AccessGranted(uint256 indexed reportId, address indexed owner, address indexed doctor);
    event AccessRevoked(uint256 indexed reportId, address indexed owner, address indexed doctor);

    error NotOwner();
    error InvalidReport();

    modifier onlyOwner(uint256 reportId) {
        if (reportId >= reports.length) revert InvalidReport();
        if (reports[reportId].owner != msg.sender) revert NotOwner();
        _;
    }

    function uploadReport(string calldata fileHash) external returns (uint256 reportId) {
        reportId = reports.length;
        reports.push(ReportCore({ fileHash: fileHash, owner: msg.sender }));
        ownerToReportIds[msg.sender].push(reportId);
        emit ReportUploaded(reportId, msg.sender, fileHash);
    }

    function grantAccess(uint256 reportId, address doctor) external onlyOwner(reportId) {
        reportAccess[reportId][doctor] = true;
        emit AccessGranted(reportId, msg.sender, doctor);
    }

    function revokeAccess(uint256 reportId, address doctor) external onlyOwner(reportId) {
        reportAccess[reportId][doctor] = false;
        emit AccessRevoked(reportId, msg.sender, doctor);
    }

    function canAccess(uint256 reportId, address user) external view returns (bool) {
        if (reportId >= reports.length) return false;
        ReportCore memory r = reports[reportId];
        return (r.owner == user) || reportAccess[reportId][user];
    }

    function getReport(uint256 reportId) external view returns (string memory fileHash, address owner) {
        if (reportId >= reports.length) revert InvalidReport();
        ReportCore memory r = reports[reportId];
        return (r.fileHash, r.owner);
    }

    function getMyReportIds(address owner) external view returns (uint256[] memory) {
        return ownerToReportIds[owner];
    }

    function reportCount() external view returns (uint256) { return reports.length; }
}
