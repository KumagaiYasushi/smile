export type MaterialFolder = { folderId: string; folderPath: string };

// Ordinary Dropbox navigation, not a shared link or permission grant.
export function dropboxFolderAddress(path: string) {
  return 'https://www.dropbox.com/home' + path.split('/').map(encodeURIComponent).join('/');
}
