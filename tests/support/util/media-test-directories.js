import fs from 'node:fs';
import path from 'node:path';

export function createMediaDirectories(tempRoot) {
    const directories = {
        root: tempRoot,
        avatars: path.join(tempRoot, 'User Avatars'),
        backgrounds: path.join(tempRoot, 'backgrounds'),
        characters: path.join(tempRoot, 'characters'),
        extensions: path.join(tempRoot, 'extensions'),
        worlds: path.join(tempRoot, 'worlds'),
        thumbnailsAvatar: path.join(tempRoot, 'thumbnails', 'avatar'),
        thumbnailsAvatarMobile: path.join(tempRoot, 'thumbnails', 'avatar', 'mobile'),
        thumbnailsBg: path.join(tempRoot, 'thumbnails', 'bg'),
        thumbnailsBgMobile: path.join(tempRoot, 'thumbnails', 'bg', 'mobile'),
        thumbnailsPersona: path.join(tempRoot, 'thumbnails', 'persona'),
        thumbnailsPersonaMobile: path.join(tempRoot, 'thumbnails', 'persona', 'mobile'),
    };
    for (const directory of Object.values(directories)) {
        fs.mkdirSync(directory, { recursive: true });
    }
    return directories;
}
