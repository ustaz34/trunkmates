<!-- agent-brain:start -->
## Trunkmates Shared Protocol

Other agents work in this repository at the same time; Trunkmates connects them. Its hooks do most of it by themselves, and its MCP server says which tool helps when. What you need to know:

- Land on the main branch with `trunkmates land`, not with `git push`: it runs the tests and waits for its turn.
- Before you change something others use too (a name, a parameter, an endpoint, a table), announce it with `publish_contract`.
- When you learned something the next session would have to find out again, save it with `memory_save`; the others cannot see a local note. Leave out secrets and paths of your own machine.
- Leave unfinished work with `save_handoff`; go on with earlier work with `resume_task`.
<!-- agent-brain:end -->
