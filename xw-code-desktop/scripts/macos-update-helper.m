#import <AppKit/AppKit.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

static BOOL isOwnedStage(NSString *stage, NSString *installed) {
    struct stat info;
    return [stage.stringByDeletingLastPathComponent isEqual:installed.stringByDeletingLastPathComponent] &&
           [stage.lastPathComponent hasPrefix:@".xw-code-update-"] &&
           lstat(stage.fileSystemRepresentation, &info) == 0 && S_ISDIR(info.st_mode) &&
           info.st_uid == getuid() && (info.st_mode & 077) == 0;
}

static BOOL anotherInstance(NSString *installed, pid_t parent) {
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        char resolved[PATH_MAX];
        const char *bundle = app.bundleURL.fileSystemRepresentation;
        if (app.processIdentifier != parent && !app.terminated && bundle &&
            realpath(bundle, resolved) && strcmp(resolved, installed.fileSystemRepresentation) == 0) return YES;
    }
    return NO;
}

// LaunchServices applies normal macOS launch policy. An explicit failure lets us
// restore the old bundle; on timeout the request may still complete, so retain both.
typedef NS_ENUM(NSInteger, LaunchResult) { LaunchFailed, LaunchStarted, LaunchPending };

static LaunchResult launch(NSString *installed, NSString *profile) {
    // LaunchServices can open a different installation by bundle ID if this one
    // is incomplete. Never hand it a missing executable or discard the backup
    // on the strength of a successful launch elsewhere.
    NSString *binary = [installed stringByAppendingPathComponent:@"Contents/MacOS/XW Code"];
    struct stat info;
    const char *path = binary.fileSystemRepresentation;
    if (lstat(path, &info) != 0 || !S_ISREG(info.st_mode) || access(path, X_OK) != 0) return LaunchFailed;

    NSWorkspaceOpenConfiguration *config = NSWorkspaceOpenConfiguration.configuration;
    config.createsNewApplicationInstance = YES;
    config.environment = @{ @"DSH_DESKTOP_USER_DATA": profile };
    __block BOOL done = NO;
    __block LaunchResult result = LaunchPending;
    [NSWorkspace.sharedWorkspace openApplicationAtURL:[NSURL fileURLWithPath:installed]
                                       configuration:config
                                   completionHandler:^(NSRunningApplication *app, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            char resolved[PATH_MAX];
            const char *actual = app.executableURL.fileSystemRepresentation;
            if (!app || error) result = LaunchFailed;
            else if (actual && realpath(actual, resolved))
                result = strcmp(resolved, binary.fileSystemRepresentation) == 0 ? LaunchStarted : LaunchFailed;
            // If the process path is unavailable, keep both bundles as on timeout.
            done = YES;
        });
    }];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:60];
    while (!done && deadline.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    return result;
}

static void report(NSString *profile, NSString *message) {
    NSString *file = [profile stringByAppendingPathComponent:@"update-install-error.txt"];
    [message writeToFile:file atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 4) return 1;
        NSString *installed = @(argv[1]), *stage = @(argv[2]), *profile = @(argv[3]);
        NSString *candidate = [stage stringByAppendingPathComponent:@"XW Code.app"];
        char resolved[PATH_MAX];
        if (!installed.isAbsolutePath || ![installed.pathExtension isEqual:@"app"] ||
            !realpath(installed.fileSystemRepresentation, resolved) ||
            strcmp(resolved, installed.fileSystemRepresentation) ||
            !profile.isAbsolutePath || [profile isEqual:installed] ||
            [profile hasPrefix:[installed stringByAppendingString:@"/"]] ||
            !isOwnedStage(stage, installed)) return 1;
        struct stat initial, current;
        const char *oldPath = installed.fileSystemRepresentation, *newPath = candidate.fileSystemRepresentation;
        int lock = open(oldPath, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
        if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB) || fstat(lock, &initial)) return 1;

        pid_t parent = getppid();
        if (parent <= 1 || anotherInstance(installed, parent)) return 1;
        int queue = kqueue();
        struct kevent event;
        EV_SET(&event, parent, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
        if (queue < 0 || kevent(queue, &event, 1, NULL, 0, NULL) < 0) return 1;
        if (write(STDOUT_FILENO, "ready\n", 6) != 6) return 1;
        close(STDOUT_FILENO);

        NSFileManager *files = NSFileManager.defaultManager;
        struct timespec timeout = {120, 0};
        int count;
        do { count = kevent(queue, NULL, 0, &event, 1, &timeout); } while (count < 0 && errno == EINTR);
        if (count != 1 || (event.flags & EV_ERROR) || !(event.fflags & NOTE_EXIT)) {
            report(profile, @"等待 XW Code 退出超时，更新未安装。");
            [files removeItemAtPath:stage error:nil];
            return 1;
        }
        if (lstat(oldPath, &current) || current.st_dev != initial.st_dev || current.st_ino != initial.st_ino ||
            anotherInstance(installed, parent)) {
            report(profile, @"安装目录或运行实例已变更，请重新检查更新。");
            [files removeItemAtPath:stage error:nil];
            return 1;
        }
        if (renamex_np(oldPath, newPath, RENAME_SWAP) != 0) {
            report(profile, @"macOS 未能替换应用，请检查安装目录的权限和可用空间。");
            [files removeItemAtPath:stage error:nil];
            launch(installed, profile);
            return 1;
        }
        LaunchResult result = launch(installed, profile);
        if (result == LaunchStarted) {
            [files removeItemAtPath:stage error:nil];
            return 0;
        }
        if (result == LaunchFailed && renamex_np(oldPath, newPath, RENAME_SWAP) == 0) {
            report(profile, @"macOS 未能启动更新后的应用，已恢复原版本。");
            [files removeItemAtPath:stage error:nil];
            launch(installed, profile);
        } else {
            report(profile, [@"更新后的启动状态待确认，原版本保存在 " stringByAppendingString:candidate]);
        }
        return 1;
    }
}
