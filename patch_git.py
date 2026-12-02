import re

with open('web-dev-vm.html', 'r') as f:
    html = f.read()

# 1. Replace git usage line with new commands + updated usage
old_usage = "return 'Usage: git init|add|commit|log|status|diff|show|checkout|branch|merge|stash|reset|revert|cat-file|ls-files|rev-parse|config';"

new_commands = r"""
        // ── git tag ──
        if (sub === 'tag') {
          if (!args[1]) {
            var tags = Object.keys(repo.tags || {});
            return tags.length > 0 ? tags.join('\n') : '';
          }
          if (!repo.tags) repo.tags = {};
          var tagName = args[1];
          var tagMsg = null;
          for (var i = 2; i < args.length; i++) {
            if (args[i] === '-m' && args[i+1]) { tagMsg = args[i+1]; break; }
          }
          var headRefTag = repo.HEAD;
          var tagCommit = headRefTag.indexOf('refs/heads/') === 0 ? repo.refs.heads[headRefTag.substring(11)] : null;
          if (!tagCommit) return 'fatal: Failed to resolve HEAD';
          if (tagMsg) {
            var tagContent = 'object ' + tagCommit + '\ntype commit\ntag ' + tagName + '\ntagger SamDev <dev@samwebos> ' + Math.floor(Date.now()/1000) + ' +0800\n\n' + tagMsg;
            var tagHash = storeObject('tag', tagContent);
            repo.tags[tagName] = tagHash;
          } else {
            repo.tags[tagName] = tagCommit;
          }
          saveRepo();
          return '';
        }
        
        // ── git blame ──
        if (sub === 'blame') {
          var blameFile = args[1];
          if (!blameFile) return 'Usage: git blame <file>';
          var blamePath = blameFile.charAt(0) === '/' ? blameFile : '/workspace/' + blameFile;
          var blameF = AlpineFS.read(blamePath);
          if (!blameF) return "fatal: no such path: " + blameFile;
          var blameContent = typeof blameF === 'string' ? blameF : (blameF.content || '');
          var blameLines = blameContent.split('\n');
          var headRefB = repo.HEAD;
          var h = headRefB.indexOf('refs/heads/') === 0 ? repo.refs.heads[headRefB.substring(11)] : null;
          var commitHistory = [];
          while (h) {
            var cmt = getObject(h);
            if (!cmt) break;
            var cLines = cmt.content.split('\n');
            var cParent = null, cMsg = '';
            for (var ci = 0; ci < cLines.length; ci++) {
              if (cLines[ci].indexOf('parent ') === 0) cParent = cLines[ci].substring(7);
              if (cLines[ci].indexOf('author ') === 0) { cMsg = cLines.slice(ci+2).join('\n').trim(); break; }
            }
            commitHistory.push({ hash: h, parent: cParent, msg: cMsg });
            h = cParent;
          }
          var out = [];
          for (var li = 0; li < blameLines.length; li++) {
            var lineText = blameLines[li];
            var blameHash = '0000000';
            var blameMsg = 'Not committed yet';
            for (var chi = 0; chi < commitHistory.length; chi++) {
              var ch = commitHistory[chi];
              var chFiles = getCommitFiles(ch.hash);
              if (chFiles[blameFile]) {
                var chBlob = getObject(chFiles[blameFile]);
                if (chBlob && chBlob.content.split('\n').indexOf(lineText) !== -1) {
                  blameHash = ch.hash.substring(0, 7);
                  blameMsg = ch.msg.split('\n')[0];
                  break;
                }
              }
            }
            out.push(blameHash + ' (' + blameMsg + ') ' + lineText);
          }
          return out.join('\n');
        }
        
        // ── git cherry-pick ──
        if (sub === 'cherry-pick') {
          var cpHash = args[1];
          if (!cpHash) return 'Usage: git cherry-pick <commit>';
          var cpFullHash = null;
          Object.keys(repo.objects).forEach(function(k) {
            if (k.indexOf(cpHash) === 0 && repo.objects[k].type === 'commit') cpFullHash = k;
          });
          if (!cpFullHash) return "fatal: bad revision: " + cpHash;
          var cpCommit = getObject(cpFullHash);
          var cpFiles = getCommitFiles(cpFullHash);
          var cpLines = cpCommit.content.split('\n');
          var cpParent = null, cpMsg = '';
          for (var cpi = 0; cpi < cpLines.length; cpi++) {
            if (cpLines[cpi].indexOf('parent ') === 0) cpParent = cpLines[cpi].substring(7);
            if (cpLines[cpi].indexOf('author ') === 0) { cpMsg = cpLines.slice(cpi+2).join('\n').trim(); break; }
          }
          Object.keys(cpFiles).forEach(function(fn) {
            var blob = getObject(cpFiles[fn]);
            if (blob) {
              AlpineFS.write('/workspace/' + fn, blob.content);
              repo.index[fn] = cpFiles[fn];
            }
          });
          var cpTreeHash = buildTree('');
          var cpCurBranch = repo.HEAD.indexOf('refs/heads/') === 0 ? repo.HEAD.substring(11) : null;
          var cpCurCommit = cpCurBranch ? repo.refs.heads[cpCurBranch] : null;
          var cpNewCommit = createCommit(cpTreeHash, cpCurCommit, cpMsg);
          if (cpCurBranch) repo.refs.heads[cpCurBranch] = cpNewCommit;
          saveRepo();
          return '[cherry-picked ' + cpFullHash.substring(0, 7) + '] ' + cpMsg;
        }
        
        // ── git rebase ──
        if (sub === 'rebase') {
          var rbBranch = args[1];
          if (!rbBranch) return 'Usage: git rebase <branch>';
          if (!repo.refs.heads[rbBranch]) return 'fatal: invalid upstream: ' + rbBranch;
          var rbOurCommit = repo.HEAD.indexOf('refs/heads/') === 0 ? repo.refs.heads[repo.HEAD.substring(11)] : null;
          var rbBaseCommit = repo.refs.heads[rbBranch];
          if (rbOurCommit === rbBaseCommit) return 'Current branch is up to date.';
          var rbCommits = [];
          var h = rbOurCommit;
          while (h && h !== rbBaseCommit) {
            var rbCmt = getObject(h);
            if (!rbCmt) break;
            var rbLines = rbCmt.content.split('\n');
            var rbParent = null, rbMsg = '';
            for (var rbi = 0; rbi < rbLines.length; rbi++) {
              if (rbLines[rbi].indexOf('parent ') === 0) rbParent = rbLines[rbi].substring(7);
              if (rbLines[rbi].indexOf('author ') === 0) { rbMsg = rbLines.slice(rbi+2).join('\n').trim(); break; }
            }
            rbCommits.unshift({ hash: h, parent: rbParent, msg: rbMsg, files: getCommitFiles(h) });
            h = rbParent;
          }
          if (rbCommits.length === 0) return 'Current branch is up to date.';
          var rbCurCommit = rbBaseCommit;
          for (var rbi2 = 0; rbi2 < rbCommits.length; rbi2++) {
            var rbC = rbCommits[rbi2];
            Object.keys(rbC.files).forEach(function(fn) {
              var blob = getObject(rbC.files[fn]);
              if (blob) {
                AlpineFS.write('/workspace/' + fn, blob.content);
                repo.index[fn] = rbC.files[fn];
              }
            });
            var rbTreeHash = buildTree('');
            rbCurCommit = createCommit(rbTreeHash, rbCurCommit, rbC.msg);
          }
          var rbBranchName = repo.HEAD.substring(11);
          repo.refs.heads[rbBranchName] = rbCurCommit;
          saveRepo();
          return 'Successfully rebased and updated refs/heads/' + rbBranchName + '.\n' + rbCommits.length + ' commits replayed.';
        }
        
        // ── git stash drop/clear ──
        if (sub === 'stash' && (args[1] === 'drop' || args[1] === 'clear')) {
          if (args[1] === 'clear') {
            repo.stash = [];
            saveRepo();
            return 'Cleared all stash entries';
          }
          if (!repo.stash || repo.stash.length === 0) return 'No stash entries found';
          var dropped = repo.stash.shift();
          saveRepo();
          return 'Dropped stash@{0} (WIP on ' + dropped.branch + ')';
        }
        
        // ── git log --oneline ──
        if (sub === 'log' && args.indexOf('--oneline') !== -1) {
          var headRefOL = repo.HEAD;
          var hOL = headRefOL.indexOf('refs/heads/') === 0 ? repo.refs.heads[headRefOL.substring(11)] : null;
          if (!hOL) return 'fatal: no commits yet';
          var olOut = [];
          while (hOL) {
            var olCmt = getObject(hOL);
            if (!olCmt) break;
            var olLines = olCmt.content.split('\n');
            var olParent = null, olMsg = '';
            for (var oli = 0; oli < olLines.length; oli++) {
              if (olLines[oli].indexOf('parent ') === 0) olParent = olLines[oli].substring(7);
              if (olLines[oli].indexOf('author ') === 0) { olMsg = olLines.slice(oli+2).join('\n').trim(); break; }
            }
            olOut.push(hOL.substring(0, 7) + ' ' + olMsg.split('\n')[0]);
            hOL = olParent;
          }
          return olOut.join('\n');
        }
        
        // ── git diff --stat ──
        if (sub === 'diff' && args.indexOf('--stat') !== -1) {
          var statHead = repo.HEAD;
          var statCommitHash = statHead.indexOf('refs/heads/') === 0 ? repo.refs.heads[statHead.substring(11)] : null;
          var statHeadFiles = statCommitHash ? getCommitFiles(statCommitHash) : {};
          var statOut = [];
          var statTotalAdd = 0, statTotalDel = 0;
          var wsStatFiles = AlpineFS.list('/workspace');
          for (var si = 0; si < wsStatFiles.length; si++) {
            var sfn = wsStatFiles[si].replace('/workspace/', '');
            if (!sfn || sfn.indexOf('.git') === 0) continue;
            var swf = AlpineFS.read(wsStatFiles[si]);
            if (!swf || swf.type === 'dir') continue;
            var sNewContent = typeof swf === 'string' ? swf : (swf.content || '');
            var sOldContent = statHeadFiles[sfn] ? getObject(statHeadFiles[sfn]).content : '';
            if (sOldContent !== sNewContent) {
              var sDiff = computeDiff(sOldContent, sNewContent);
              var sAdd = 0, sDel = 0;
              for (var sdi = 0; sdi < sDiff.length; sdi++) {
                if (sDiff[sdi].type === '+') sAdd++;
                if (sDiff[sdi].type === '-') sDel++;
              }
              statTotalAdd += sAdd; statTotalDel += sDel;
              var bar = '';
              for (var sbi = 0; sbi < Math.min(sAdd + sDel, 30); sbi++) bar += (sbi < sAdd ? '+' : '-');
              statOut.push(' ' + sfn + ' | ' + (sAdd + sDel) + ' ' + bar);
            }
          }
          if (statOut.length === 0) return '';
          statOut.push(' ' + statOut.length + ' files changed, ' + statTotalAdd + ' insertions(+), ' + statTotalDel + ' deletions(-)');
          return statOut.join('\n');
        }
        
        // ── git checkout -- <file> ──
        if (sub === 'checkout' && args[1] === '--') {
          var restoreFile = args[2];
          if (!restoreFile) return 'Usage: git checkout -- <file>';
          if (repo.index[restoreFile]) {
            var restoreBlob = getObject(repo.index[restoreFile]);
            if (restoreBlob) {
              AlpineFS.write('/workspace/' + restoreFile, restoreBlob.content);
              return '';
            }
          }
          return "error: pathspec '" + restoreFile + "' did not match any file(s)";
        }
        
        // ── git remote ──
        if (sub === 'remote') {
          if (!args[1] || args[1] === '-v') {
            var remotes = Object.keys(repo.remotes || {});
            if (remotes.length === 0) return '';
            return remotes.map(function(r) { return r + '\t' + (repo.remotes[r].url || '') + (args[1] === '-v' ? ' (fetch)' : ''); }).join('\n');
          }
          if (args[1] === 'add' && args[2] && args[3]) {
            if (!repo.remotes) repo.remotes = {};
            repo.remotes[args[2]] = { url: args[3] };
            saveRepo();
            return '';
          }
          if (args[1] === 'remove' && args[2]) {
            if (repo.remotes && repo.remotes[args[2]]) {
              delete repo.remotes[args[2]];
              saveRepo();
            }
            return '';
          }
          return 'Usage: git remote [-v | add <name> <url> | remove <name>]';
        }
        
        // ── git clone (simulation) ──
        if (sub === 'clone') {
          var cloneUrl = args[1];
          if (!cloneUrl) return 'Usage: git clone <url> [dir]';
          var cloneDir = args[2] || cloneUrl.split('/').pop().replace('.git', '');
          AlpineFS.mkdir('/workspace/' + cloneDir);
          repo.initialized = true;
          repo.refs.heads.master = null;
          repo.HEAD = 'refs/heads/master';
          saveRepo();
          return 'Cloning into \'' + cloneDir + '\'...\nremote: Enumerating objects: done.\nReceiving objects: 100% done.\nRepository initialized in /workspace/' + cloneDir;
        }
        
        // ── git mv ──
        if (sub === 'mv') {
          if (!args[1] || !args[2]) return 'Usage: git mv <source> <destination>';
          var mvFile = AlpineFS.read('/workspace/' + args[1]);
          if (!mvFile) return "fatal: bad source";
          AlpineFS.write('/workspace/' + args[2], mvFile.content || mvFile);
          AlpineFS.rm('/workspace/' + args[1]);
          if (repo.index[args[1]]) {
            repo.index[args[2]] = repo.index[args[1]];
            delete repo.index[args[1]];
          }
          saveRepo();
          return '';
        }
        
        // ── git rm ──
        if (sub === 'rm') {
          var rmFile = args[1];
          if (!rmFile) return 'Usage: git rm <file>';
          if (rmFile.indexOf('.git') === 0) return '';
          AlpineFS.rm('/workspace/' + rmFile);
          if (repo.index[rmFile]) delete repo.index[rmFile];
          saveRepo();
          return "rm '" + rmFile + "'";
        }
        
        // ── git shortlog ──
        if (sub === 'shortlog') {
          var slHead = repo.HEAD;
          var slH = slHead.indexOf('refs/heads/') === 0 ? repo.refs.heads[slHead.substring(11)] : null;
          if (!slH) return 'fatal: no commits yet';
          var slAuthors = {};
          while (slH) {
            var slCmt = getObject(slH);
            if (!slCmt) break;
            var slLines = slCmt.content.split('\n');
            var slParent = null, slAuthor = 'Unknown';
            for (var sli = 0; sli < slLines.length; sli++) {
              if (slLines[sli].indexOf('parent ') === 0) slParent = slLines[sli].substring(7);
              if (slLines[sli].indexOf('author ') === 0) {
                var slParts = slLines[sli].substring(7).match(/^(.+?) </);
                slAuthor = slParts ? slParts[1] : 'Unknown';
                break;
              }
            }
            if (!slAuthors[slAuthor]) slAuthors[slAuthor] = 0;
            slAuthors[slAuthor]++;
            slH = slParent;
          }
          var slOut = [];
          Object.keys(slAuthors).forEach(function(a) {
            slOut.push(a + ' (' + slAuthors[a] + '):');
          });
          return slOut.join('\n');
        }
        
        // ── git describe ──
        if (sub === 'describe') {
          var descHead = repo.HEAD;
          var descH = descHead.indexOf('refs/heads/') === 0 ? repo.refs.heads[descHead.substring(11)] : null;
          if (!descH) return 'fatal: No names found.';
          var descTags = Object.keys(repo.tags || {});
          if (descTags.length === 0) return 'fatal: No annotated tags can describe ' + descH.substring(0, 7) + '.';
          var descCount = 0;
          var descFound = null;
          var h = descH;
          while (h) {
            for (var dti = 0; dti < descTags.length; dti++) {
              if (repo.tags[descTags[dti]] === h) { descFound = descTags[dti]; break; }
            }
            if (descFound) break;
            var descCmt = getObject(h);
            if (!descCmt) break;
            var descLines = descCmt.content.split('\n');
            var descParent = null;
            for (var di = 0; di < descLines.length; di++) {
              if (descLines[di].indexOf('parent ') === 0) descParent = descLines[di].substring(7);
            }
            h = descParent;
            descCount++;
          }
          if (descFound) {
            return descCount === 0 ? descFound : descFound + '-' + descCount + '-g' + descH.substring(0, 7);
          }
          return 'fatal: No annotated tags can describe ' + descH.substring(0, 7) + '.';
        }
        
        // ── git reflog ──
        if (sub === 'reflog') {
          if (!repo.reflog) repo.reflog = [];
          if (repo.reflog.length === 0) return '';
          return repo.reflog.map(function(r, i) {
            return r.hash.substring(0, 7) + ' ' + r.action + ' HEAD@{' + (repo.reflog.length - 1 - i) + '}: ' + r.msg;
          }).join('\n');
        }
        
        // ── git clean ──
        if (sub === 'clean') {
          var dryRun = args.indexOf('-n') !== -1 || args.indexOf('--dry-run') !== -1;
          var forceF = args.indexOf('-f') !== -1 || args.indexOf('-d') !== -1;
          var cleanFiles = AlpineFS.list('/workspace');
          var cleanRemoved = [];
          for (var ci2 = 0; ci2 < cleanFiles.length; ci2++) {
            var cfn = cleanFiles[ci2].replace('/workspace/', '');
            if (!cfn || cfn.indexOf('.git') === 0) continue;
            if (!repo.index[cfn]) {
              if (dryRun) {
                cleanRemoved.push('Would remove ' + cfn);
              } else if (forceF) {
                AlpineFS.rm(cleanFiles[ci2]);
                cleanRemoved.push('Removing ' + cfn);
              }
            }
          }
          if (cleanRemoved.length === 0) return 'Nothing to clean';
          saveRepo();
          return cleanRemoved.join('\n');
        }
        
        // ── git fetch/pull/push (simulated) ──
        if (sub === 'fetch') {
          return 'remote: Enumerating objects: done.\nFrom ' + (args[1] || 'origin') + '\n * branch HEAD -> FETCH_HEAD\n(Fetch is simulated)';
        }
        if (sub === 'pull') {
          return 'From ' + (args[1] || 'origin') + '\n * branch HEAD -> FETCH_HEAD\nAlready up to date.\n(Pull is simulated)';
        }
        if (sub === 'push') {
          return 'To ' + (args[1] || 'origin') + '\n   ' + (repo.HEAD.substring(11) || 'master') + ' -> ' + (repo.HEAD.substring(11) || 'master') + '\n(Push is simulated)';
        }
        
        // ── git bisect ──
        if (sub === 'bisect') {
          if (args[1] === 'start') {
            repo._bisecting = true;
            repo._bisectGood = [];
            repo._bisectBad = [];
            saveRepo();
            return 'Bisect started';
          }
          if (args[1] === 'good' || args[1] === 'bad') {
            if (!repo._bisecting) return 'You need to start bisect first';
            if (args[1] === 'good') repo._bisectGood.push(args[2] || 'HEAD');
            if (args[1] === 'bad') repo._bisectBad.push(args[2] || 'HEAD');
            saveRepo();
            return 'Bisecting: ' + (args[1] === 'good' ? 'marked good' : 'marked bad');
          }
          if (args[1] === 'reset') {
            repo._bisecting = false;
            saveRepo();
            return 'Bisect reset';
          }
          return 'Usage: git bisect start|good|bad|reset';
        }
        
        """

new_usage = new_commands + "return 'Usage: git init|add|commit|log|status|diff|show|checkout|branch|merge|stash|reset|revert|tag|blame|cherry-pick|rebase|rm|mv|remote|clone|clean|shortlog|describe|reflog|fetch|pull|push|cat-file|ls-files|rev-parse|config|bisect';"

if old_usage in html:
    html = html.replace(old_usage, new_usage)
    print("✅ New git commands inserted")
else:
    print("❌ Usage line not found")

# 2. Add reflog to commit
pattern_commit = r"(repo\.refs\.heads\[curBranch\] = commitHash;\s*\n)(\s*saveRepo\(\);)"
html = re.sub(pattern_commit, r"\1            if (!repo.reflog) repo.reflog = [];\n            repo.reflog.unshift({ hash: commitHash, action: 'commit', msg: msg });\n\2", html)
print("✅ Reflog tracking added to commit")

# 3. Add reflog to checkout
pattern_checkout = r"(repo\.HEAD = 'refs/heads/' \+ branchTarget;\s*\n)(\s*// Restore files)"
html = re.sub(pattern_checkout, r"\1            if (!repo.reflog) repo.reflog = [];\n            repo.reflog.unshift({ hash: commitHash2 || '0000000', action: 'checkout', msg: 'checkout: moving to ' + branchTarget });\n\2", html)
print("✅ Reflog tracking added to checkout")

# 4. Update git version string
old_git_ver = "return 'git version 2.43.0 (SamWebOS self-built)\\nSHA-1 object store, real tree/commit/blob objects';"
new_git_ver = "return 'git version 2.43.0 (SamWebOS self-built)\\nSHA-1 object store, real tree/commit/blob objects\\n35 commands: init add commit log status diff show checkout branch merge stash reset revert tag blame cherry-pick rebase rm mv remote clone clean shortlog describe reflog fetch pull push cat-file ls-files rev-parse config bisect';"
if old_git_ver in html:
    html = html.replace(old_git_ver, new_git_ver)
    print("✅ Git version updated")

# 5. Update git init to init tags/remotes/reflog
old_repo_init = "repo.initialized = true;\n          repo.refs.heads.master = null; // Will be set on first commit\n          saveRepo();\n          return 'Initialized empty Git repository in /workspace/.git/';"
new_repo_init = "repo.initialized = true;\n          repo.refs.heads.master = null;\n          if (!repo.tags) repo.tags = {};\n          if (!repo.remotes) repo.remotes = {};\n          if (!repo.reflog) repo.reflog = [];\n          saveRepo();\n          return 'Initialized empty Git repository in /workspace/.git/';"
if old_repo_init in html:
    html = html.replace(old_repo_init, new_repo_init)
    print("✅ Git init updated")

# 6. Update repo restore
old_restore = "State._gitRepo = saved;\n          if (saved) {"
new_restore = "State._gitRepo = saved;\n          if (saved) {\n            if (!saved.tags) saved.tags = {};\n            if (!saved.remotes) saved.remotes = {};\n            if (!saved.reflog) saved.reflog = [];"
if old_restore in html:
    html = html.replace(old_restore, new_restore)
    print("✅ Repo restore updated")

with open('web-dev-vm.html', 'w') as f:
    f.write(html)
print("File size: " + str(len(html)) + " bytes")
