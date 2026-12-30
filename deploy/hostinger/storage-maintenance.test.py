import importlib.util
from pathlib import Path
import tempfile
import unittest
import os
import io
import json
import sys
import types
from contextlib import redirect_stdout
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('storage_maintenance',Path(__file__).with_name('storage-maintenance.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

def image(identity, repo='recruiter-backend', created='2026-01-01', tags=None):
 return {'Id':identity,'Created':created,'RepoTags':tags or ['seemplify/'+repo+':hostinger-'+identity*40]}

class SafetyContracts(unittest.TestCase):
 def test_every_container_and_three_distinct_rollback_images_are_protected(self):
  rows=[image(str(i),created='2026-01-0'+str(i)) for i in range(1,6)]
  self.assertEqual([row['Id'] for row in m.select_images(rows,{'1'})],['2'])
 def test_workspace_milo_lms_and_unknown_tags_are_never_selected(self):
  rows=[image('a',repo=repo) for repo in ['workspace','milo','lms','learning','experience']]
  rows += [image('b',tags=['seemplify/recruiter-backend:manual-recovery'])]
  self.assertEqual(m.select_images(rows,set(),keep=0),[])
 def test_aliases_cannot_consume_the_rollback_budget(self):
  latest=image('c',created='2026-01-03',tags=['seemplify/recruiter-backend:hostinger-'+('c'*40),'seemplify/recruiter-backend:latest'])
  rows=[image('a',created='2026-01-01'),image('b',created='2026-01-02'),latest]
  self.assertEqual(m.select_images(rows,set(),keep=2),[rows[0]])
 def test_image_with_any_unclassified_alias_is_protected(self):
  row=image('a',tags=['seemplify/recruiter-backend:hostinger-'+('a'*40),'other/app:backup'])
  self.assertEqual(m.select_images([row],set(),keep=0),[])

class ArchiveSafetyContracts(unittest.TestCase):
 def test_active_revisions_and_runtime_references_are_never_archived(self):
  with tempfile.TemporaryDirectory() as directory:
   previous=m.RELEASES;m.RELEASES=Path(directory)
   try:
    folder=m.RELEASES/('a'*40);(folder/'recruiter').mkdir(parents=True);os.utime(folder,(1000,1000))
    self.assertTrue(m.eligible_release(folder,set(),[],set(),200000))
    self.assertFalse(m.eligible_release(folder,{'a'*40},[],set(),200000))
    self.assertFalse(m.eligible_release(folder,set(),[str(folder/'recruiter/runtime')],set(),200000))
    self.assertFalse(m.eligible_release(folder,set(),[],{folder.name},200000))
   finally:m.RELEASES=previous
 def test_lms_and_unknown_release_layouts_are_excluded(self):
  with tempfile.TemporaryDirectory() as directory:
   previous=m.RELEASES;m.RELEASES=Path(directory)
   try:
    folder=m.RELEASES/('b'*40);folder.mkdir();os.utime(folder,(1000,1000))
    self.assertFalse(m.eligible_release(folder,set(),[],set(),200000))
    (folder/'recruiter').mkdir();(folder/'lms').mkdir();os.utime(folder,(1000,1000))
    self.assertFalse(m.eligible_release(folder,set(),[],set(),200000))
   finally:m.RELEASES=previous

class BuildCacheContracts(unittest.TestCase):
 def run_main(self, free, *flags, returncode=0):
  """Run main() with free GiB readings in order; the last reading repeats."""
  readings=list(free);calls=[]
  def usage(_):
   value=readings.pop(0) if len(readings)>1 else readings[0]
   return types.SimpleNamespace(free=value*1024**3)
  def run(args,**_):
   calls.append(args)
   return types.SimpleNamespace(returncode=returncode,stdout='',stderr='daemon busy\n' if returncode else '')
  def command(args):
   return '[]' if 'inspect' in args else ''
  fcntl=types.SimpleNamespace(LOCK_EX=2,LOCK_NB=4,flock=lambda *_:None)
  with tempfile.TemporaryDirectory() as directory:
   root=Path(directory);out=io.StringIO()
   with patch.dict(sys.modules,{'fcntl':fcntl}),patch.object(m.os,'O_NOFOLLOW',0,create=True),patch.object(m.os,'open',return_value=0),\
     patch.object(m.shutil,'disk_usage',usage),patch.object(m.subprocess,'run',run),patch.object(m,'command',command),\
     patch.object(m,'current_references',return_value=[]),patch.object(m,'RELEASES',root),patch.object(m,'ARCHIVES',root/'none'),\
     patch.object(m,'GATEWAY_ARCHIVES',root/'none'),patch.object(sys,'argv',['tool',*flags]),redirect_stdout(out):
    m.main()
  return json.loads(out.getvalue()),calls
 def test_low_space_prunes_only_unused_build_cache(self):
  report,calls=self.run_main([5],'--apply')
  self.assertEqual(calls,[['docker','builder','prune','--force']])
  self.assertEqual(report['buildCache'],'pruned')
 def test_enough_space_keeps_the_build_cache(self):
  report,calls=self.run_main([90],'--apply')
  self.assertTrue(report['sufficientHeadroom']);self.assertEqual(calls,[])
 def test_cache_is_kept_when_removing_images_freed_enough(self):
  report,calls=self.run_main([5,5,60],'--apply')
  self.assertEqual(report['buildCache'],'kept');self.assertEqual(calls,[])
 def test_preview_removes_nothing(self):
  report,calls=self.run_main([5])
  self.assertEqual(calls,[]);self.assertFalse(report['applied'])
 def test_a_failed_prune_is_reported_and_does_not_stop_the_clean_up(self):
  report,_=self.run_main([5],'--apply',returncode=1)
  self.assertEqual(report['buildCache'],'failed: daemon busy');self.assertIn('freeGiB',report)

class InstallContracts(unittest.TestCase):
 def test_the_clean_up_timer_is_installed_and_turned_on(self):
  text=Path(__file__).with_name('install-storage-policy.sh').read_text()
  self.assertIn('seemplify-storage-maintenance.service seemplify-storage-maintenance.timer; do',text)
  self.assertRegex(text,r'systemctl enable --now .*seemplify-storage-maintenance\.timer')

if __name__=='__main__':unittest.main()
