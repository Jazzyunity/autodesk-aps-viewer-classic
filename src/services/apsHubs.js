import { DataManagementClient } from '@aps_sdk/data-management';
import { sdkManager } from './apsAuth.js';

const dataManagementClient = new DataManagementClient({ sdkManager });

/**
 * Lists accessible Autodesk hubs (BIM 360, ACC, Fusion Team, Personal).
 * @param {string} accessToken 3-legged user access token
 */
export async function getHubs(accessToken) {
  const resp = await dataManagementClient.getHubs({ accessToken });
  return (resp?.data || []).map((hub) => ({
    id: hub.id,
    name: hub.attributes?.name || hub.id,
    type: 'hub',
    hubType: hub.attributes?.extension?.type || 'hubs:autodesk.core:Hub',
    hasChildren: true,
  }));
}

/**
 * Lists projects within a hub.
 * @param {string} hubId
 * @param {string} accessToken
 */
export async function getProjects(hubId, accessToken) {
  const resp = await dataManagementClient.getHubProjects(hubId, { accessToken });
  return (resp?.data || []).map((project) => ({
    id: project.id,
    hubId,
    name: project.attributes?.name || project.id,
    type: 'project',
    projectType: project.attributes?.extension?.type || 'projects:autodesk.core:Project',
    hasChildren: true,
  }));
}

/**
 * Lists top-level folders in a project.
 * @param {string} hubId
 * @param {string} projectId
 * @param {string} accessToken
 */
export async function getTopFolders(hubId, projectId, accessToken) {
  const resp = await dataManagementClient.getProjectTopFolders(hubId, projectId, { accessToken });
  return (resp?.data || []).map((folder) => ({
    id: folder.id,
    projectId,
    name: folder.attributes?.displayName || folder.attributes?.name || folder.id,
    type: 'folder',
    hasChildren: true,
  }));
}

/**
 * Lists subfolders and items inside a folder.
 * @param {string} projectId
 * @param {string} folderId
 * @param {string} accessToken
 */
export async function getFolderContents(projectId, folderId, accessToken) {
  const resp = await dataManagementClient.getFolderContents(projectId, folderId, { accessToken });
  const results = [];
  for (const entry of resp?.data || []) {
    const extType = entry.attributes?.extension?.type || '';
    const isFolder = entry.type === 'folders';
    const isSupportedItem =
      entry.type === 'items' &&
      (extType.includes('File') || extType.includes('C4RModel') || !extType);
    if (!isFolder && !isSupportedItem) {
      continue;
    }
    const displayName = entry.attributes?.displayName || entry.attributes?.name;
    if (!displayName) continue;
    results.push({
      id: entry.id,
      projectId,
      name: displayName,
      type: isFolder ? 'folder' : 'item',
      extensionType: extType,
      hasChildren: true,
    });
  }
  return results;
}

/**
 * Lists versions of an item, resolving each version's viewable derivative URN.
 * @param {string} projectId
 * @param {string} itemId
 * @param {string} accessToken
 */
export async function getItemVersions(projectId, itemId, accessToken) {
  const resp = await dataManagementClient.getItemVersions(projectId, itemId, { accessToken });
  return (resp?.data || []).map((version) => {
    const versionMatch = String(version.id || '').match(/\?version=(\d+)$/);
    const versionNumber = versionMatch ? Number(versionMatch[1]) : version.attributes?.versionNumber || 1;
    const derivativeUrn = version.relationships?.derivatives?.data?.id || null;
    const displayName = version.attributes?.displayName || version.attributes?.name || 'Model';
    return {
      id: version.id,
      versionNumber,
      name: `v${versionNumber} — ${displayName}`,
      displayName,
      fileType: version.attributes?.fileType || displayName.split('.').pop() || '',
      lastModifiedTime: version.attributes?.lastModifiedTime || '',
      lastModifiedUserName: version.attributes?.lastModifiedUserName || '',
      urn: derivativeUrn,
      hasViewable: Boolean(derivativeUrn),
      type: 'version',
      hasChildren: false,
    };
  });
}
