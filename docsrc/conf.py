from photon_platform.publish.global_conf import *
import geometor.seer as module

version = module.__version__

org = "geometor"
org_name = "GEOMETOR"

repo = "seer"
repo_name = "seer"

setup_globals(org, org_name, repo, repo_name)

site_title = "SEER"
project = site_title
html_title = f"{site_title} • {org_name}"
